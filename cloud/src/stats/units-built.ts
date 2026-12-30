// How often the focal players build each common military unit once they have its
// tech.

import { MILITARY_CYCLE_CLASS } from "../../../src/lib/game-detail/unit-class";
import { UNIT_STATS } from "../generated/unit-stats";
import type { ChartBundleCore } from "./types";
import { dedupeSeatRows } from "./pick-rates";

export interface UnitsProducedRow {
	game_id: string;
	player_index: number;
	unit_type: string;
	count: number;
	xml_game_id: string | null;
	total_turns: number;
}

// Military units that need a tech and belong to no one nation. A nation's own
// units have no tech of their own, and neither does the Militia. The mounted ones
// also need a horse, camel or elephant resource, which is not checked here.
const COMMON_UNITS = Object.entries(UNIT_STATS).flatMap(([unit, stat]) =>
	stat.tech !== null &&
	stat.nation === null &&
	MILITARY_CYCLE_CLASS[stat.cycle ?? ""]
		? [{ unit, tech: stat.tech }]
		: [],
);

// When both players of a game uploaded it, the longer upload's rows are used.
// `rows` are the focal seats' trained units, civilians included, so a seat with
// no rows is one whose units are not known, and it is not counted. `hasTech` says
// whether a seat had finished a tech by the end of the game.
export function buildUnitsBuilt(
	rows: readonly UnitsProducedRow[],
	hasTech: (
		seat: { game_id: string; player_index: number },
		tech: string,
	) => boolean,
): ChartBundleCore["unitsBuilt"] {
	const seats = new Map<
		string,
		{ game_id: string; player_index: number; built: Map<string, number> }
	>();
	for (const r of dedupeSeatRows(rows)) {
		const key = `${r.game_id}|${r.player_index}`;
		const seat = seats.get(key) ?? {
			game_id: r.game_id,
			player_index: r.player_index,
			built: new Map<string, number>(),
		};
		seats.set(key, seat);
		seat.built.set(r.unit_type, r.count);
	}
	return COMMON_UNITS.map(({ unit, tech }) => {
		const totals = { unit_type: unit, seats: 0, seats_built: 0, units: 0 };
		for (const seat of seats.values()) {
			if (!hasTech(seat, tech)) continue;
			const built = seat.built.get(unit) ?? 0;
			totals.seats += 1;
			totals.units += built;
			if (built > 0) totals.seats_built += 1;
		}
		return totals;
	}).filter((u) => u.seats > 0);
}
