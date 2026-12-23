import type { TournamentMatch, TournamentMatchPart } from "$lib/api-cloud";
import { nowMs } from "$lib/stores/now.svelte";
import {
	CalendarDateTime,
	Time,
	type DateValue,
} from "@internationalized/date";
import {
	partInstant,
	partPlayedAt,
	upcomingPartsAt,
	type NumberedPartOf,
} from "./sesh";

// The part rules the Worker's Discord posts share live in sesh.ts and take the
// time as an argument. This module is where the frontend reads them.
export { CAST_GRACE_MS, partInstant, scheduledParts } from "./sesh";

export type NumberedPart = NumberedPartOf<TournamentMatch>;

// Part-aware helpers over a match's scheduled parts (migration 0029). A match
// is one game played across one or more "parts" (sittings); each part carries
// its own time, caster, and stream links. The single-schedule surfaces (schedule
// page, matches table, sesh export) read a match's schedule through these.

export function matchParts(m: TournamentMatch): TournamentMatchPart[] {
	return m.parts ?? [];
}

// A match's status for display, refining the raw match status with parts info:
//   completed    — reported or forfeit.
//   in_progress  — pending, but a scheduled part's time has already passed, so
//                  play has started (single session underway, or split across
//                  sittings) and a result is pending.
//   scheduled    — pending with an upcoming (still-future) part and none started.
//   unscheduled  — pending, no part scheduled at all.
// Byes return null (auto-resolved, nothing to show).
export type MatchDisplayStatus =
	"completed" | "in_progress" | "scheduled" | "unscheduled";

// Shared chip wording for the display statuses. Unscheduled matches don't get
// a chip (absence of a schedule isn't worth a badge), so it's not listed.
export const MATCH_STATUS_LABEL: Record<
	Exclude<MatchDisplayStatus, "unscheduled">,
	string
> = {
	scheduled: "Scheduled",
	in_progress: "In progress",
	completed: "Completed",
};

export function matchDisplayStatus(
	m: TournamentMatch,
): MatchDisplayStatus | null {
	if (m.status === "complete" || m.status === "forfeit") return "completed";
	if (m.status === "bye") return null;
	if (hasStartedPart(m)) return "in_progress";
	if (isMatchScheduled(m)) return "scheduled";
	return "unscheduled";
}

// True once any scheduled part's time has passed — the match is underway (or
// awaiting its result). Reactive: reads the shared clock (nowMs), so consumers
// reclassify as the current time crosses a part's scheduled instant.
export function hasStartedPart(m: TournamentMatch): boolean {
	const now = nowMs();
	return matchParts(m).some((p) => {
		const t = partInstant(p);
		return t != null && t <= now;
	});
}

// The next upcoming (still-future) part, or null when none is ahead. A match
// reads by when it will NEXT be played, so parts already started are skipped — a
// fully-past schedule with no result has no next part (and reads as in_progress
// via matchDisplayStatus, which checks hasStartedPart first). A sitting under way
// is livePart's answer, not this one. Reactive: reads the shared clock (nowMs),
// so a part drops out of "next" as its instant passes. Ties keep the earlier
// part in list order.
function nextScheduledPart(m: TournamentMatch): TournamentMatchPart | null {
	const now = nowMs();
	let next: TournamentMatchPart | null = null;
	let nextT = Infinity;
	for (const p of matchParts(m)) {
		const t = partInstant(p);
		if (t == null || t < now) continue; // no usable time, or already passed
		if (t < nextT) {
			nextT = t;
			next = p;
		}
	}
	return next;
}

// The sitting being played right now: the most recently started part that
// hasn't aged out of its live window, or null when none is under way. Drawn
// from the same predicate liveAndUpcoming's LIVE list uses — started, and not
// partPlayed — rather than re-deriving the window, so a whole-match row and the
// part rows can't disagree about which sitting is live. Most recent rather than
// earliest because when two sittings sit close enough to both be inside the
// window, the later one is the one actually being played. Classifies every part
// against one `now`, as liveAndUpcoming does, so a single pass can't straddle
// the boundary.
function livePart(m: TournamentMatch): TournamentMatchPart | null {
	const now = nowMs();
	let live: TournamentMatchPart | null = null;
	let liveT = -Infinity;
	for (const p of matchParts(m)) {
		const t = partInstant(p);
		if (t == null || t > now || partPlayed(p, now)) continue;
		// >= so equal times keep the later part in list order.
		if (t >= liveT) {
			liveT = t;
			live = p;
		}
	}
	return live;
}

// The match's most recent part that has a time at all — "who was on last".
// Not clock-aware: a match whose whole schedule is still ahead resolves to its
// final sitting, which is why this is the fallback below rather than a rule any
// surface uses on its own.
function latestScheduledPart(m: TournamentMatch): TournamentMatchPart | null {
	let latest: TournamentMatchPart | null = null;
	let latestT = -Infinity;
	for (const p of matchParts(m)) {
		const t = partInstant(p);
		if (t == null) continue;
		// >= so equal times keep the later part in list order.
		if (t >= latestT) {
			latestT = t;
			latest = p;
		}
	}
	return latest;
}

// The one sitting a whole match reads by: the one being played right now if any
// is — so a sitting that started an hour ago is what the match is about rather
// than the one after it — else the one still ahead, else, once nothing is ahead,
// the one it was last played at. Null when no part has a time yet.
//
// The single answer a whole-match row gets when it asks which sitting it is
// about: the time the row shows (matchSortInstant) and the casters and cast
// buttons that sit beside it (rowPart) both resolve through here, because
// resolving them apart is what let a split match advertise its next sitting's
// time next to a LATER sitting's empty caster list — a scheduled, casted game
// reading "needs a caster". Stream links are the deliberate exception: a match
// row lists every sitting's (rowStreams), because a match's extra POVs and VODs
// are its archive rather than a claim about who is on next.
//
// A live sitting beats the one after it because what that closes is a
// disagreement with the part-row surfaces: rolling at the start instant moved a
// whole-match row on to tomorrow's casterless sitting the moment tonight's
// began, while Live & Upcoming went on showing tonight's live and cast. livePart
// asks the same question those rows do instead of re-deriving the window from
// the constant, so the two agree for exactly as long as a sitting reads as live
// — by construction rather than by two places sharing a number. Reactive
// throughout, so the answer rolls to the following sitting as the window closes,
// keeping the pair in step.
export function matchSittingPart(
	m: TournamentMatch,
): TournamentMatchPart | null {
	return livePart(m) ?? nextScheduledPart(m) ?? latestScheduledPart(m);
}

// A match counts as scheduled once it has an upcoming part still ahead. A
// sitting that has started is under way, not scheduled — which is exactly what
// nextScheduledPart answers, and why matchSittingPart asks livePart ahead of it.
export function isMatchScheduled(m: TournamentMatch): boolean {
	return nextScheduledPart(m) != null;
}

// Combine a part's independent date + time controls into the stored UTC instant
// (ISO-8601) — the single source of truth shared by the editor's live preview
// and the popover's save, so the two can never disagree. A date is required; a
// cleared time defaults to midnight.
export function partToIso(
	date: DateValue | undefined,
	time: Time | undefined,
	tz: string,
): string | null {
	if (!date) return null;
	const t = time ?? new Time(0, 0);
	const dt = new CalendarDateTime(
		date.year,
		date.month,
		date.day,
		t.hour,
		t.minute,
	);
	return dt.toDate(tz).toISOString();
}

// partPlayedAt (sesh.ts) against the shared reactive clock (nowMs), so a part
// slides into the played group as it ages out. Callers already threading a
// `now` (liveAndUpcoming) pass theirs in so every part in one pass is
// classified against the same instant.
export function partPlayed(part: TournamentMatchPart, now = nowMs()): boolean {
	return partPlayedAt(part, now);
}

// upcomingPartsAt (sesh.ts) against the shared reactive clock (nowMs), like its
// sibling helpers here, so a $derived that lists these, such as the Cast view,
// drops a sitting as its time passes instead of waiting for the next data
// refetch.
export function upcomingScheduledParts(
	matches: TournamentMatch[],
	graceMs = 0,
): NumberedPart[] {
	return upcomingPartsAt(matches, nowMs(), graceMs);
}
