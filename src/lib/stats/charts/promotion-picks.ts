// The numbers and labels that PromotionPicksPanel draws. Uses relative imports
// so cloud's unit tests can import it.

import {
	EFFECT_UNITS,
	PROMOTION_EFFECT_UNITS,
	type EffectUnit,
} from "../../generated/effect-units";
import { formatEnum } from "../../utils/formatting";
import type { ChartBundleCore } from "../types";

// The fewest games a promotion must have been taken in to be listed, where each
// player's side of a game counts as one. In samples of 81 local duels, which is
// about one tournament, this left enough promotions to list for every class of
// unit, and the shares were within about 15% to 30% of those from all 320 duels.
export const PROMOTION_PICK_MIN_GAMES = 8;

// A class with fewer listed promotions than this is left out.
const MIN_LISTED = 3;

type BundleClass = ChartBundleCore["promotionPicks"][number];

// The order the panel lists them in.
const UNIT_CLASS_LABELS: ReadonlyArray<[BundleClass["unit_class"], string]> = [
	["infantry", "Infantry"],
	["ranged", "Ranged"],
	["mounted", "Mounted"],
	["siege", "Siege"],
	["ships", "Ships"],
];

export interface PromotionPickRow {
	promotion: string;
	units: number;
	games: number;
	average: number;
}

export interface PromotionPickClass {
	unit_class: BundleClass["unit_class"];
	label: string;
	rows: PromotionPickRow[];
	// The promotions taken in too few games to list, the most common first.
	below: string[];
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

/** Each class of unit with its promotions, the most taken first. */
export function promotionPickClasses(
	bundle: Pick<ChartBundleCore, "promotionPicks">,
): { classes: PromotionPickClass[]; missing: string[] } {
	const classes: PromotionPickClass[] = [];
	const missing: string[] = [];
	for (const [unit_class, label] of UNIT_CLASS_LABELS) {
		const promotions = [
			...(bundle.promotionPicks.find((c) => c.unit_class === unit_class)
				?.promotions ?? []),
		].sort(
			(a, b) =>
				b.units - a.units ||
				promotionName(a.promotion).localeCompare(promotionName(b.promotion)),
		);
		const listed = promotions.filter(
			(p) => p.seats >= PROMOTION_PICK_MIN_GAMES,
		);
		if (listed.length < MIN_LISTED) {
			missing.push(label);
			continue;
		}
		classes.push({
			unit_class,
			label,
			rows: listed.map(({ promotion, units, seats }) => ({
				promotion,
				units,
				games: seats,
				average: units / seats,
			})),
			below: promotions
				.filter((p) => p.seats < PROMOTION_PICK_MIN_GAMES)
				.map((p) => p.promotion),
		});
	}
	return { classes, missing };
}
