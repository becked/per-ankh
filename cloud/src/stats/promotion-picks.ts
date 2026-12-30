// Which promotion the focal players' units of each type took first.

import type { ChartBundleCore } from "./types";
import { dedupeSeatRows, effectiveChoices } from "./pick-rates";
import { wilsonInterval } from "./wonder-order";

export interface PromotionPickRow {
	game_id: string;
	player_index: number;
	unit_type: string;
	promotion: string;
	units: number;
	xml_game_id: string | null;
	total_turns: number;
	// Used only to group one person's games for the 95% range. It must never
	// be in the bundle.
	online_id: string | null;
}

// When both players of a game uploaded it, the longer upload's rows are used. A
// seat with no counted unit in the longer upload falls back to the shorter one.
// `rows` are the focal seats' picks. `groupBy` names whose choices a row is.
export function buildPromotionPicks(
	rows: readonly PromotionPickRow[],
	groupBy: (row: PromotionPickRow) => string,
): ChartBundleCore["promotionPicks"] {
	const byUnit = new Map<string, PromotionPickRow[]>();
	for (const r of dedupeSeatRows(rows)) {
		const held = byUnit.get(r.unit_type);
		if (held) held.push(r);
		else byUnit.set(r.unit_type, [r]);
	}
	return [...byUnit].map(([unit_type, picks]) => {
		// Every person's units of this type, and how many took each promotion.
		const offered = new Map<string, number>();
		const taken = new Map<string, Map<string, number>>();
		for (const p of picks) {
			const who = groupBy(p);
			offered.set(who, (offered.get(who) ?? 0) + p.units);
			const by = taken.get(p.promotion) ?? new Map<string, number>();
			by.set(who, (by.get(who) ?? 0) + p.units);
			taken.set(p.promotion, by);
		}
		const units = picks.reduce((n, p) => n + p.units, 0);
		return {
			unit_type,
			units,
			promotions: [...taken].map(([promotion, by]) => {
				const picked = [...by.values()].reduce((n, u) => n + u, 0);
				const share = picked / units;
				const groups = [...offered].map(([who, n]) => ({
					offered: n,
					taken: by.get(who) ?? 0,
				}));
				const range = wilsonInterval(share, effectiveChoices(share, groups));
				return { promotion, units: picked, low: range.low, high: range.high };
			}),
		};
	});
}
