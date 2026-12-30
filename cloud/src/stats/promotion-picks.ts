// How often the focal players' units of each class have each promotion.

import {
	MILITARY_CYCLE_CLASS,
	type UnitClass,
} from "../../../src/lib/game-detail/unit-class";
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
		const cls = MILITARY_CYCLE_CLASS[UNIT_STATS[r.unit_type]?.cycle ?? ""];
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
