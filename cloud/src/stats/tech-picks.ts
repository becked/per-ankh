// How often each tech card is taken when it is in a player's hand.

import type { ChartBundleCore } from "./types";
import { median } from "./median";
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

// Both players of a duel can upload the same game. This keeps each seat from
// one upload, the one with more turns, or the lower game_id when they are equal
// (the rule dedupeSeatRecords uses).
export function dedupeTechDraws(rows: readonly TechDrawRow[]): TechDrawRow[] {
	const seat = (r: TechDrawRow) =>
		`${r.xml_game_id ?? r.game_id}|${r.player_index}`;
	const best = new Map<string, TechDrawRow>();
	for (const r of rows) {
		const held = best.get(seat(r));
		if (
			!held ||
			r.total_turns > held.total_turns ||
			(r.total_turns === held.total_turns && r.game_id < held.game_id)
		) {
			best.set(seat(r), r);
		}
	}
	return rows.filter((r) => best.get(seat(r))?.game_id === r.game_id);
}

// The number of independent draws that would give a rate the same standard
// error as these draws, where each group's draws are correlated. One person
// makes many of the draws and tends to choose the same cards, so counting every
// draw as independent would make the 95% range too narrow.
function effectiveDraws(
	rate: number,
	groups: ReadonlyArray<{ drawn: number; taken: number }>,
): number {
	const drawn = groups.reduce((n, g) => n + g.drawn, 0);
	if (groups.length < 2) return drawn;
	const squares = groups.reduce(
		(sum, g) => sum + (g.taken - rate * g.drawn) ** 2,
		0,
	);
	const variance =
		(squares / drawn ** 2) * (groups.length / (groups.length - 1));
	if (variance === 0) return drawn;
	return Math.min(drawn, (rate * (1 - rate)) / variance);
}

// `rows` are the focal seats' draws. `groupBy` names whose choices a row is, and
// `turnFinished` gives the turn a seat finished a tech it took.
export function buildTechPicks(
	rows: readonly TechDrawRow[],
	groupBy: (row: TechDrawRow) => string,
	turnFinished: (row: TechDrawRow) => number | undefined,
): ChartBundleCore["techPicks"] {
	const byTech = new Map<string, TechDrawRow[]>();
	for (const r of dedupeTechDraws(rows)) {
		const held = byTech.get(r.tech);
		if (held) held.push(r);
		else byTech.set(r.tech, [r]);
	}
	return [...byTech].map(([tech, seats]) => {
		const groups = new Map<string, { drawn: number; taken: number }>();
		for (const s of seats) {
			const g = groups.get(groupBy(s)) ?? { drawn: 0, taken: 0 };
			g.drawn += s.drawn;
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
			effectiveDraws(rate, [...groups.values()]),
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
