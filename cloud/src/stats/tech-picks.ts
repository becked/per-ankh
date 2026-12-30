// How often each tech card is taken when it is in a player's hand.

import type { ChartBundleCore } from "./types";
import { median } from "./median";
import { dedupeSeatRows, effectiveChoices } from "./pick-rates";
import { wilsonInterval } from "./wonder-order";

export interface TechDrawRow {
	game_id: string;
	player_index: number;
	tech: string;
	drawn: number;
	taken: number;
	xml_game_id: string | null;
	total_turns: number;
	// Used only to group one person's games for the 95% range. It must never
	// be in the bundle.
	online_id: string | null;
}

// `rows` are the focal seats' draws. `groupBy` names whose choices a row is, and
// `turnFinished` gives the turn a seat finished a tech it took.
export function buildTechPicks(
	rows: readonly TechDrawRow[],
	groupBy: (row: TechDrawRow) => string,
	turnFinished: (row: TechDrawRow) => number | undefined,
): ChartBundleCore["techPicks"] {
	const byTech = new Map<string, TechDrawRow[]>();
	for (const r of dedupeSeatRows(rows)) {
		const held = byTech.get(r.tech);
		if (held) held.push(r);
		else byTech.set(r.tech, [r]);
	}
	return [...byTech].map(([tech, seats]) => {
		const groups = new Map<string, { offered: number; taken: number }>();
		for (const s of seats) {
			const g = groups.get(groupBy(s)) ?? { offered: 0, taken: 0 };
			g.offered += s.drawn;
			g.taken += s.taken;
			groups.set(groupBy(s), g);
		}
		const drawn = seats.reduce((n, s) => n + s.drawn, 0);
		const taken = seats.reduce((n, s) => n + s.taken, 0);
		const rate = taken / drawn;
		const takers = seats.filter((s) => s.taken > 0);
		const turns = takers.map(turnFinished).filter((t) => t !== undefined);
		const range = wilsonInterval(
			rate,
			effectiveChoices(rate, [...groups.values()]),
		);
		return {
			tech,
			drawn,
			taken,
			rate,
			low: range.low,
			high: range.high,
			seats: seats.length,
			seats_taken: takers.length,
			median_turn: turns.length > 0 ? median(turns) : null,
		};
	});
}
