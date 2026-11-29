// The momentum panel's turn summary rows: the battles read off military power
// and the event-log rows for one scored point's window. MomentumPanel.svelte
// renders them under the shown turn, and the Worker's model-written summary
// (cloud/src/momentum-summary/) quotes them for each turning point, so a
// sentence and the rows under it use the same terms.
//
// The source of truth: the Worker's copy at cloud/src/momentum-rows.ts is
// GENERATED from this file (`npm run bake:momentum -- --mirror-only`, through
// scripts/momentum-mirror.ts), and a regeneration test pins it byte-for-byte.

import type { EventLog } from "$lib/types/EventLog";
import { formatEnum, stripMarkup } from "$lib/utils/formatting";
import type { MomentumPoint } from "./momentum";

export type SummaryRow = { kind: string; who: string | null; text: string };

/** The two sides' labels, curve orientation: `a` is the side `p` is for. */
export interface SideLabels {
	a: string;
	b: string;
}

// Battles aren't in the event log — derive them the owglick way, from
// military-power drops across the window. Both sides bleeding hard is a
// trade (named for who lost less); one side collapsing alone is an army
// destroyed.
export function battlesFor(
	p: MomentumPoint,
	before: MomentumPoint | null,
	labels: SideLabels,
): SummaryRow[] {
	if (!before) return [];
	const da = p.sa[3] - before.sa[3];
	const db = p.sb[3] - before.sb[3];
	const out: SummaryRow[] = [];
	const f = (v: number): string => `${v > 0 ? "+" : ""}${Math.round(v)}`;
	if (da < -25 && db < -25) {
		if (Math.abs(da - db) < 15) {
			out.push({
				kind: "battle",
				who: null,
				text: `battle, even trade (${labels.a} ${f(da)} · ${labels.b} ${f(db)} power)`,
			});
		} else {
			const [winner, wl, ll] =
				da > db ? [labels.a, da, db] : [labels.b, db, da];
			out.push({
				kind: "battle",
				who: winner,
				text: `won the trade (${f(wl)} vs ${f(ll)} power)`,
			});
		}
	} else if (da < -60 || db < -60) {
		out.push({
			kind: "battle",
			who: da < db ? labels.a : labels.b,
			text: `army destroyed (${f(Math.min(da, db))} power)`,
		});
	}
	return out;
}

// Events logged in the window since the previous scored turn — data, not
// attribution.
export const SUMMARY_ROW_KINDS: Record<string, string> = {
	CITY_FOUNDED: "city",
	WONDER_ACTIVITY: "wonder",
	LAW_ADOPTED: "law",
	TECH_DISCOVERED: "tech",
	RELIGION_FOUNDED: "religion",
	THEOLOGY_ESTABLISHED: "theology",
	CHARACTER_SUCCESSION: "succession",
	TEAM_DIPLOMACY: "war",
	OCCURRENCE: "event",
};

// The turns these rows cover: everything after the previous scored point, up
// to this one. Adjacent points make that a single turn; a gap in the scored
// series (featsAt skips a turn when either side is missing power, orders or
// science) stretches it. Every row in the window, in log order: the panel
// shows the first four, and the summary applies its own rules.
export function logRowsFor(
	p: MomentumPoint,
	before: MomentumPoint | null,
	eventLogs: readonly EventLog[],
): SummaryRow[] {
	const from = before ? before.turn : p.turn - 1;
	return eventLogs
		.filter(
			(e) =>
				e.turn > from &&
				e.turn <= p.turn &&
				SUMMARY_ROW_KINDS[e.log_type] != null,
		)
		.map((e) => ({
			kind: SUMMARY_ROW_KINDS[e.log_type],
			who: e.player_name as string | null,
			text: stripMarkup(e.description) || formatEnum(e.log_type, ""),
		}));
}
