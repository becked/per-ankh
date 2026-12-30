// The numbers and labels that PromotionPicksPanel draws. Uses relative imports
// so cloud's unit tests can import it.

import {
	EFFECT_UNITS,
	FIRST_PROMOTIONS,
	PROMOTION_EFFECT_UNITS,
	UNIT_EFFECT_UNITS,
	type EffectUnit,
} from "../../generated/effect-units";
import { formatEnum, unitName } from "../../utils/formatting";
import type { ChartBundleCore } from "../types";

// The fewest units of a type that must be counted to list it.
export const PROMOTION_PICK_MIN_UNITS = 100;

// PROMOTIONS_AVAILABLE in globalsInt.xml.
const HAND_SIZE = 4;

export const PICK_GROUPS = [
	{ label: "Far above average", min: 2 },
	{ label: "Above average", min: 1.3 },
	{ label: "About average", min: 0.7 },
	{ label: "Below average", min: 0 },
] as const;
export type PickGroup = (typeof PICK_GROUPS)[number]["label"];

export interface PromotionPickRow {
	promotion: string;
	units: number;
	// How many times as often the promotion was taken as a random pick from a
	// first hand would take it, and the 95% range of that.
	times: number;
	low: number | null;
	high: number | null;
	group: PickGroup;
}

export interface PromotionPickUnit {
	unit_type: string;
	units: number;
	rows: PromotionPickRow[];
}

/** The effect a promotion gives, which holds its name and icon. */
export function promotionEffect(promotion: string): EffectUnit | null {
	return EFFECT_UNITS[PROMOTION_EFFECT_UNITS[promotion]] ?? null;
}

export function promotionName(promotion: string): string {
	return (
		promotionEffect(promotion)?.name ?? formatEnum(promotion, "PROMOTION_")
	);
}

/** A number of times as the panel prints it, such as 3.6×. */
export function formatTimes(times: number): string {
	return `${times.toFixed(1)}×`;
}

// The group comes from the number the panel prints, so that a promotion shown
// as 2.0× is never listed under a group that ends below 2.
export function pickGroup(times: number): PickGroup {
	const shown = Number(times.toFixed(1));
	return (PICK_GROUPS.find((g) => shown >= g.min) ?? PICK_GROUPS[3]).label;
}

// The chance that each promotion is in the first hand a unit of this type is
// dealt, for a unit that starts with none of them. Only those are counted (see
// migration 0073). Unit.updatePromotionsAvailable (Unit.cs:14435) deals one
// priority promotion at random, then three more at random from all that are
// left. Units with more promotions to draw from see each one less often, and the
// priority ones come up more often than the rest, so the raw counts don't
// compare.
export function firstHandOdds(unitType: string): Map<string, number> {
	const own = UNIT_EFFECT_UNITS[unitType] ?? [];
	const valid = Object.keys(FIRST_PROMOTIONS).filter((promotion) => {
		const effect = PROMOTION_EFFECT_UNITS[promotion];
		const units = EFFECT_UNITS[effect]?.validUnits;
		return !own.includes(effect) && (units?.includes(unitType) ?? true);
	});
	const first = 1 / valid.filter((p) => FIRST_PROMOTIONS[p]).length;
	const later = (HAND_SIZE - 1) / (valid.length - 1);
	return new Map(
		valid.map((p) => [
			p,
			FIRST_PROMOTIONS[p] ? first + (1 - first) * later : later,
		]),
	);
}

// The listed unit types, the most common first, each with every promotion its
// first hand can hold. A promotion no unit took has no row in the bundle, and it
// is listed here with 0 and no range. About 1% of the counted units (26 of 3,110
// in local saves) hold a promotion that is never in a first hand. 14 hold
// Sentinel and 10 hold Saddleborn, which are no longer promotions, and 2 hold
// Healer, which needs another promotion first. They count in the unit total and
// are not listed.
export function promotionPickUnits(
	bundle: Pick<ChartBundleCore, "promotionPicks">,
): PromotionPickUnit[] {
	return bundle.promotionPicks
		.filter((u) => u.units >= PROMOTION_PICK_MIN_UNITS)
		.map(({ unit_type, units, promotions }) => {
			const taken = new Map(promotions.map((p) => [p.promotion, p]));
			const rows = [...firstHandOdds(unit_type)].map(([promotion, odds]) => {
				const pick = taken.get(promotion);
				const random = odds / HAND_SIZE;
				const times = (pick?.units ?? 0) / units / random;
				return {
					promotion,
					units: pick?.units ?? 0,
					times,
					low: pick?.low == null ? null : pick.low / random,
					high: pick?.high == null ? null : pick.high / random,
					group: pickGroup(times),
				};
			});
			rows.sort(
				(a, b) =>
					b.times - a.times ||
					promotionName(a.promotion).localeCompare(promotionName(b.promotion)),
			);
			return { unit_type, units, rows };
		})
		.sort(
			(a, b) =>
				b.units - a.units ||
				unitName(a.unit_type).localeCompare(unitName(b.unit_type)),
		);
}
