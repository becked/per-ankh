// The text of the tournament's Discord posts, and the part rules it is built
// on. The matches page's copy buttons and the Worker's bot posts
// (cloud/src/tournament/discord-posts.ts) both build their text here, so a
// pasted post and a bot post read the same.
//
// The Worker cannot resolve `$lib` or import a Svelte store. So this module
// imports relatively, takes the match shape structurally, and takes the current
// time as an argument. Frontend code that wants the reactive clock reads these
// rules through parts.ts, which passes it in.
import { padMatchNumber } from "./match-numbers";
import {
	matchSlotDisplayName,
	matchupLabel,
	type MatchDisplayNameLike,
} from "./match-occupant";

interface SeshPart {
	scheduled_at: string | null;
	casters: { name: string | null; display_name: string | null }[];
	streams: { url: string }[];
}

export interface SeshMatch extends MatchDisplayNameLike {
	match_number: number | null;
	// Admin-only on the API, so null for everyone else.
	slot_a_discord_id?: string | null;
	slot_b_discord_id?: string | null;
	parts: SeshPart[];
}

// A part's scheduled instant as epoch ms, or null when it has no usable time.
// Unscheduled (scheduled_at null) and unparseable collapse to the same answer
// because no caller distinguishes them — both mean "this part has no time to
// compare against". The one place that turns the stored string into a number,
// so the time-window helpers don't each re-derive it. Note epoch 0 is a valid
// instant: test the result with `!= null`, never for truthiness.
export function partInstant(
	part: Pick<SeshPart, "scheduled_at">,
): number | null {
	if (part.scheduled_at == null) return null;
	const t = Date.parse(part.scheduled_at);
	return Number.isNaN(t) ? null : t;
}

// A part's display index within its match (1-based) and whether the match is
// split (≥2 parts). The "(Part K)" label is shown only for split matches — a
// single-session match reads as just "Match NNN".
export interface NumberedPartOf<M extends SeshMatch> {
	match: M;
	part: M["parts"][number];
	partNumber: number; // 1-based position in the match's parts list
	split: boolean; // true when the match has ≥2 parts
}

// Flatten a match list into its individual scheduled parts, soonest first. Each
// entry knows its match, its 1-based part number, and whether the match is
// split (so callers can decide whether to render the "(Part K)" suffix).
export function scheduledParts<M extends SeshMatch>(
	matches: M[],
): NumberedPartOf<M>[] {
	const out: NumberedPartOf<M>[] = [];
	for (const match of matches) {
		const split = match.parts.length >= 2;
		match.parts.forEach((part, i) => {
			if (part.scheduled_at == null) return;
			out.push({ match, part, partNumber: i + 1, split });
		});
	}
	out.sort((a, b) =>
		(a.part.scheduled_at ?? "").localeCompare(b.part.scheduled_at ?? ""),
	);
	return out;
}

// The grace window the caster-facing surfaces use: a sitting stays "upcoming"
// (and so still claimable / still listed as needing a caster) for 2h past its
// start time, because a caster can still hop on to cast a match that began a
// little while ago. Shared so every cast surface uses the identical window.
export const CAST_GRACE_MS = 2 * 60 * 60 * 1000;

// How long after a sitting's scheduled start it still counts as "live" for the
// viewer-facing Live & Upcoming panel. A sitting whose start is inside this
// window is plausibly still being broadcast, so it reads as live; once the
// window closes the game has almost certainly finished (and its ephemeral
// youtube/twitch `…/live` link has gone dead), so it ages out of the panel even
// if nobody has reported the result yet. Nothing signals the end of a sitting
// until a result is reported, so this is the only thing bounding how long a
// finished-but-unreported match lingers as "live" — which is why it is set
// shorter than the longest game rather than longer, and why it coincides with
// CAST_GRACE_MS above without being the same rule. partPlayedAt below is the
// only place it becomes a boundary, so every surface that asks whether a
// sitting is still live — the part rows, and livePart (parts.ts) for a
// whole-match row — gets one answer, and a whole-match row names the sitting
// the part rows badge as live.
export const LIVE_WINDOW_MS = 2 * 60 * 60 * 1000;

// True once a sitting has aged out of LIVE_WINDOW_MS — its broadcast window
// has closed, so the part was plausibly played to completion.
export function partPlayedAt(
	part: Pick<SeshPart, "scheduled_at">,
	now: number,
): boolean {
	const t = partInstant(part);
	return t != null && t <= now - LIVE_WINDOW_MS;
}

// Matches a post can list: still to be decided, and not a bye.
function openMatches<M extends SeshMatch>(matches: M[]): M[] {
	return matches.filter((m) => m.status === "pending" && m.slot_b_id != null);
}

// Upcoming scheduled parts of still-pending, non-bye matches, soonest first.
// graceMs keeps a just-started sitting visible (e.g. the cast surfaces pass
// CAST_GRACE_MS so a match that began 20 minutes ago is still claimable); 0
// means strictly future. The one definition of "upcoming" shared by every
// surface that lists it, so they can't drift.
export function upcomingPartsAt<M extends SeshMatch>(
	matches: M[],
	now: number,
	graceMs = 0,
): NumberedPartOf<M>[] {
	const cutoff = now - graceMs;
	return scheduledParts(openMatches(matches)).filter((np) => {
		const t = partInstant(np.part);
		return t != null && t >= cutoff;
	});
}

// An open match whose every sitting has aged out (partPlayedAt, which owns
// that boundary) did not finish in its last session — a finished match gets
// its save uploaded and reported promptly, so a still-open one is between
// sittings and owes the schedule its next part. Returns that next part's
// number, or null when the match doesn't owe one: a sitting still ahead or
// plausibly live. The caller has already handled a match with no parts and one
// with an open part.
function owedPartNumber(match: SeshMatch, now: number): number | null {
	return match.parts.every((p) => partPlayedAt(p, now))
		? match.parts.length + 1
		: null;
}

// A single "sesh.fyi"-style match line for a Discord post:
//   "Match NNN (Part Y) - <versus> - <t:UNIX:F> (<t:UNIX:R>)"
// `<t:UNIX:F>` renders the full local date, `<t:UNIX:R>` the relative
// "in X hours/days". The "(Part Y)" tag shows only for split matches; the
// timestamp is omitted when the sitting has no time yet (a "to be scheduled"
// line). `versus` is the caller's already-built "A v B" (matchupLabel) — a
// mention in the admin posts, a plain name otherwise. Shared by every sesh
// post, so the line format lives in exactly one place.
export function seshMatchLine(opts: {
	matchNumber: number | null;
	versus: string;
	partNumber: number;
	split: boolean;
	scheduledAt?: string | null;
}): string {
	const num = opts.matchNumber != null ? padMatchNumber(opts.matchNumber) : "?";
	const partTag = opts.split ? `(Part ${opts.partNumber}) ` : "";
	let line = `Match ${num} ${partTag}- ${opts.versus}`;
	if (opts.scheduledAt) {
		const unix = Math.floor(Date.parse(opts.scheduledAt) / 1000);
		line += ` - <t:${unix}:F> (<t:${unix}:R>)`;
	}
	return line;
}

// The "A v B" matchup for a sesh post: each side prefers a real Discord `<@id>`
// mention (pings the player) when we have the id — an admin-only field, so posts
// carry mentions for admins and plain display names for everyone else — and
// falls back to the slot's display name (then "?") when there's no id. The bye
// rule lives in `matchupLabel`. Shared by every sesh post so this
// mention/fallback logic isn't copied.
export function seshVersus(
	match: SeshMatch,
	slotLabels: Record<string, string>,
): string {
	return matchupLabel(match, (side) => {
		const id = side === "a" ? match.slot_a_discord_id : match.slot_b_discord_id;
		return id
			? `<@${id}>`
			: (matchSlotDisplayName(match, side, slotLabels) ?? "?");
	});
}

// Caster status suffix for a scheduled part: the streamer (first caster) and
// any co-casters, plus their stream links, or "[needs a caster]" when nobody's
// signed up. Stream URLs are wrapped in <> so Discord suppresses the giant
// link-preview embeds — a column of them would be unreadable.
function casterTag(part: SeshPart): string {
	if (part.casters.length === 0) return " [needs a caster]";
	const names = part.casters.map((c) => c.display_name ?? c.name ?? "?");
	const [streamer, ...co] = names;
	const by = co.length ? `${streamer} with ${co.join(", ")}` : streamer;
	const links = part.streams.map((s) => `<${s.url}>`).join(" ");
	return ` [cast by ${by}]${links ? ` ${links}` : ""}`;
}

// One line of a post. `match` is set on a match line, whose players the line
// mentions. `part` is set when the line names a scheduled sitting.
export interface SeshLine<M extends SeshMatch> {
	text: string;
	match?: M;
	part?: M["parts"][number];
}

export interface SeshPost<M extends SeshMatch> {
	lines: SeshLine<M>[];
	// How many scheduled sittings the post lists. A post with none is only
	// worth sending when somebody asked for the text, as a copy button does.
	scheduledCount: number;
}

export function seshPostText(post: SeshPost<SeshMatch>): string {
	return post.lines.map((l) => l.text).join("\n");
}

// A header, a blank line, and one line per sitting. `emptyText` stands in for
// the lines when there are none.
export function sittingsPost<M extends SeshMatch>(
	header: string,
	sittings: NumberedPartOf<M>[],
	slotLabels: Record<string, string>,
	opts: { tagCasters: boolean; emptyText?: string },
): SeshPost<M> {
	const lines = sittings.map(
		({ match, part, partNumber, split }): SeshLine<M> => ({
			text:
				seshMatchLine({
					matchNumber: match.match_number,
					versus: seshVersus(match, slotLabels),
					partNumber,
					split,
					scheduledAt: part.scheduled_at,
				}) + (opts.tagCasters ? casterTag(part) : ""),
			match,
			part,
		}),
	);
	return {
		lines: [
			{ text: header },
			{ text: "" },
			...(lines.length || opts.emptyText === undefined
				? lines
				: [{ text: opts.emptyText }]),
		],
		scheduledCount: lines.length,
	};
}

// "To be scheduled" = matches still owing a time: never scheduled at all;
// carrying a part without one yet (a split match heading into "Part 2, time
// TBD" — see #91); or still pending after every sitting aged out — the game
// didn't finish in its last session (a finished match gets reported promptly),
// so it owes a next sitting without the TO having to add a blank part by hand.
// A match with a sitting still ahead or plausibly live doesn't belong here. The
// part tag mirrors the "Upcoming" lines: shown for any split match, including
// the synthetic next part (it is by definition part 2+).
function toBeScheduledLines<M extends SeshMatch>(
	matches: M[],
	slotLabels: Record<string, string>,
	now: number,
): SeshLine<M>[] {
	return openMatches(matches)
		.sort((a, b) => (a.match_number ?? 0) - (b.match_number ?? 0))
		.flatMap((match) => {
			// Every line in this block is the same match with no time, so only
			// the part tag varies — bind the match once rather than repeating it
			// per branch.
			const line = (partNumber: number, split: boolean): SeshLine<M> => ({
				text: seshMatchLine({
					matchNumber: match.match_number,
					versus: seshVersus(match, slotLabels),
					partNumber,
					split,
				}),
				match,
			});
			if (match.parts.length === 0) return [line(1, false)];
			const split = match.parts.length >= 2;
			// An open part is one with no usable time — partInstant's answer, not
			// a raw null check, so a part carrying an unparseable time lands here
			// instead of falling through both this branch and owedPartNumber
			// (which reads the same helper) and vanishing from the post.
			const open = match.parts.flatMap((part, i) =>
				partInstant(part) == null ? [line(i + 1, split)] : [],
			);
			if (open.length > 0) return open;
			const next = owedPartNumber(match, now);
			return next != null ? [line(next, true)] : [];
		});
}

// Every upcoming sitting, soonest first, each with its caster tag, so the post
// doubles as a watch-and-recruit announcement. Then the matches still owing a
// time. Lists only sittings still ahead, with no grace: a forward-looking
// schedule post shouldn't name a sitting whose time has passed.
export function upcomingPost<M extends SeshMatch>(
	matches: M[],
	slotLabels: Record<string, string>,
	now: number,
): SeshPost<M> {
	const { lines, scheduledCount } = sittingsPost(
		"Upcoming matches",
		upcomingPartsAt(matches, now),
		slotLabels,
		{ tagCasters: true, emptyText: "(none scheduled)" },
	);
	const unscheduled = toBeScheduledLines(matches, slotLabels, now);
	if (unscheduled.length) {
		lines.push(
			{ text: "" },
			{ text: "To be scheduled" },
			{ text: "" },
			...unscheduled,
		);
	}
	return { lines, scheduledCount };
}

// The upcoming sittings with no caster. The same rule and the same grace as the
// Cast tab, so a just-started sitting the tab still flags is listed here too.
// Every line needs a caster, so none carries a tag saying so.
export function needsCastersPost<M extends SeshMatch>(
	matches: M[],
	slotLabels: Record<string, string>,
	now: number,
): SeshPost<M> {
	return sittingsPost(
		"Matches needing casters",
		upcomingPartsAt(matches, now, CAST_GRACE_MS).filter(
			({ part }) => part.casters.length === 0,
		),
		slotLabels,
		{ tagCasters: false, emptyText: "(none — all covered)" },
	);
}
