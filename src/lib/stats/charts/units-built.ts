// The numbers that UnitsBuiltPanel draws. Uses relative imports so cloud's unit
// tests can import it.

import { unitName } from "../../utils/formatting";
import type { ChartBundleCore } from "../types";

// The fewest games in which a player had a unit's tech for the unit to be
// listed, where each player's side of a game counts as one. In samples of local
// duels, a share counted from 20 to 30 of them was about 7 points from the share
// in all 320 duels, and one from 10 to 15 was about 11 points off.
export const UNITS_BUILT_MIN_GAMES = 20;

export interface UnitsBuiltRow {
	unit_type: string;
	games: number;
	// The share of those games in which the player built the unit.
	share: number;
	// How many they built in the games they built any in, or null for none.
	average: number | null;
}

/** The listed units, the most often built first, and the rest by name. */
export function unitsBuiltRows(bundle: Pick<ChartBundleCore, "unitsBuilt">): {
	rows: UnitsBuiltRow[];
	below: string[];
} {
	const rows = bundle.unitsBuilt
		.filter((u) => u.seats >= UNITS_BUILT_MIN_GAMES)
		.map((u) => ({
			unit_type: u.unit_type,
			games: u.seats,
			share: u.seats_built / u.seats,
			average: u.seats_built > 0 ? u.units / u.seats_built : null,
		}))
		.sort(
			(a, b) =>
				b.share - a.share ||
				unitName(a.unit_type).localeCompare(unitName(b.unit_type)),
		);
	const below = bundle.unitsBuilt
		.filter((u) => u.seats < UNITS_BUILT_MIN_GAMES)
		.map((u) => unitName(u.unit_type))
		.sort((a, b) => a.localeCompare(b));
	return { rows, below };
}
