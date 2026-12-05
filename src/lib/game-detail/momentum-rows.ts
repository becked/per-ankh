// The momentum panel's turn summary rows: each side's loss of military power
// and the event-log rows for one scored point's window, and the names the panel
// gives the momentum dimensions. MomentumPanel.svelte renders them under the
// shown turn, and the Worker's model-written summary
// (cloud/src/momentum-summary/) quotes them for each turning point, so a
// sentence and the panel under it use the same terms.
//
// The source of truth: the Worker's copy at cloud/src/momentum-rows.ts is
// GENERATED from this file (`npm run bake:momentum -- --mirror-only`, through
// scripts/momentum-mirror.ts), and a regeneration test pins it byte-for-byte.

import type { EventLog } from "$lib/types/EventLog";
import { formatEnum, stripMarkup } from "$lib/utils/formatting";
import { ECO5, type MomentumPoint } from "./momentum";

export type SummaryRow = { kind: string; who: string | null; text: string };

/** The two sides' labels, curve orientation: `a` is the side `p` is for. */
export interface SideLabels {
	a: string;
	b: string;
}

/** The ECO5 yields by the game's names: Money, Food, Iron, Stone, Wood. */
export const ECO_NAMES: readonly string[] = ECO5.map((y) =>
	formatEnum(y, "YIELD_"),
);

// Each momentum dimension by name, in the panel and in the summary's input.
// Growth, Orders and Science are the game's yield names
// (Reference/XML/Infos/text-yield.xml). Eco is the scorer's tally over the ECO5
// yields; the game has no word for the five together, so it is named by them.
// Military Power is what the rest of the app calls the stat.
export const DIM_NAMES: Readonly<Record<string, string>> = {
	growth: "Growth",
	orders: "Orders",
	science: "Science",
	eco: `${ECO_NAMES.slice(0, -1).join(", ")} and ${ECO_NAMES[ECO_NAMES.length - 1]}`,
	mil: "Military Power",
};

/** The kind of the row that reports a side's loss of military power. */
export const MILITARY_LOSS_KIND = "military power";

// The save keeps each side's military power per turn (the sum of its units'
// strength, Player.calculateTotalStrength) and not what changed it, so a loss
// is read off the drop since the previous scored point. A side gets a row when
// its drop exceeds 60, or exceeds 25 while the other side's does too.
export function militaryLossesFor(
	p: MomentumPoint,
	before: MomentumPoint | null,
	labels: SideLabels,
): SummaryRow[] {
	if (!before) return [];
	const drops = [
		{ who: labels.a, d: p.sa[3] - before.sa[3] },
		{ who: labels.b, d: p.sb[3] - before.sb[3] },
	];
	const both = drops.every((x) => x.d < -25);
	return drops
		.filter((x) => both || x.d < -60)
		.map((x) => ({
			kind: MILITARY_LOSS_KIND,
			who: x.who,
			text: `down ${Math.round(-x.d).toLocaleString("en-US")}`,
		}));
}

// Events logged in the window since the previous scored turn — data, not
// attribution. Each kind is the game's own label for the log type, the header
// it shows on the log entry (TEXT_UI_EVENT_LOG_<type> in
// Reference/XML/Infos/text-ui.xml), lowercased as running text.
export const SUMMARY_ROW_KINDS: Record<string, string> = {
	CITY_FOUNDED: "city founded",
	WONDER_ACTIVITY: "wonder activity",
	LAW_ADOPTED: "law adopted",
	TECH_DISCOVERED: "technology discovered",
	RELIGION_FOUNDED: "religion founded",
	THEOLOGY_ESTABLISHED: "theology established",
	CHARACTER_SUCCESSION: "succession",
	TEAM_DIPLOMACY: "national diplomacy",
	OCCURRENCE: "occurrence",
};

// The turns these rows cover: everything after the previous scored point, up
// to this one. Adjacent points make that a single turn; a gap in the scored
// series (featsAt skips a turn when either side is missing power, orders or
// science) stretches it. Every log of a summary kind in the window, in log
// order.
export function logsFor(
	p: MomentumPoint,
	before: MomentumPoint | null,
	eventLogs: readonly EventLog[],
): EventLog[] {
	const from = before ? before.turn : p.turn - 1;
	return eventLogs.filter(
		(e) =>
			e.turn > from &&
			e.turn <= p.turn &&
			SUMMARY_ROW_KINDS[e.log_type] != null,
	);
}

/** One log's row. */
export function logRow(e: EventLog): SummaryRow {
	return {
		kind: SUMMARY_ROW_KINDS[e.log_type],
		who: e.player_name as string | null,
		// stripMarkup drops a link's sprite and size tags and keeps the spaces
		// on both sides of them ("Founded  Tarhuntassa"), so runs collapse here.
		// Collapsing in stripMarkup would change the parser's and the bakers'
		// output too.
		text:
			stripMarkup(e.description).replace(/\s+/g, " ") ||
			formatEnum(e.log_type, ""),
	};
}

// Every row in the window: the panel shows the first four, and the summary
// applies its own rules.
export function logRowsFor(
	p: MomentumPoint,
	before: MomentumPoint | null,
	eventLogs: readonly EventLog[],
): SummaryRow[] {
	return logsFor(p, before, eventLogs).map(logRow);
}
