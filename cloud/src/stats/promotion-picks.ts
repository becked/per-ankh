// How often the focal players' units of each class have each promotion.

import { UNIT_STATS } from "../generated/unit-stats";
import type { ChartBundleCore } from "./types";
import { dedupeSeatRows } from "./pick-rates";

export interface PromotionPickRow {
	game_id: string;
	player_index: number;
	unit_type: string;
	promotion: string;
	units: number;
	xml_game_id: string | null;
	total_turns: number;
}

type UnitClass = ChartBundleCore["promotionPicks"][number]["unit_class"];

// The game's <UnitCycle> groups for military units. Civilians, scouts and
// disciples are in other groups and are not counted.
const UNIT_CLASS_OF_CYCLE: Readonly<Record<string, UnitClass>> = {
	UNITCYCLE_MILITARY_INFANTRY: "infantry",
	UNITCYCLE_MILITARY_RANGED: "ranged",
	UNITCYCLE_MILITARY_MOUNTED: "mounted",
	UNITCYCLE_MILITARY_SIEGE: "siege",
	UNITCYCLE_MILITARY_WATER: "ships",
};

function unitClass(unitType: string): UnitClass | undefined {
	return UNIT_CLASS_OF_CYCLE[UNIT_STATS[unitType]?.cycle ?? ""];
}

// When both players of a game uploaded it, the longer upload's rows are used. A
// seat with no promoted unit in the longer upload falls back to the shorter one.
// `rows` are the focal seats' promotions.
export function buildPromotionPicks(
	rows: readonly PromotionPickRow[],
): ChartBundleCore["promotionPicks"] {
	const classes = new Map<
		UnitClass,
		Map<string, { units: number; seats: Set<string> }>
	>();
	for (const r of dedupeSeatRows(rows)) {
		const cls = unitClass(r.unit_type);
		if (!cls) continue;
		const promotions = classes.get(cls) ?? new Map();
		classes.set(cls, promotions);
		const held = promotions.get(r.promotion) ?? { units: 0, seats: new Set() };
		promotions.set(r.promotion, held);
		held.units += r.units;
		held.seats.add(`${r.game_id}|${r.player_index}`);
	}
	return [...classes].map(([unit_class, promotions]) => ({
		unit_class,
		promotions: [...promotions].map(([promotion, { units, seats }]) => ({
			promotion,
			units,
			seats: seats.size,
		})),
	}));
}
