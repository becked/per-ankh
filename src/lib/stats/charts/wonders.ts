// The culture level groups and build-order labels that WondersStatsPanel draws. Uses relative imports so
// cloud's unit tests can import it.

import { CULTURE_LEVELS } from "../../generated/wonders";
import { improvementDisplayName } from "../../utils/game-names";
import type { ChartBundleCore } from "../types";

export type WonderRow = ChartBundleCore["wonderStats"][number];

// The fewest games a percentage can come from. With fewer, the win rate is shown
// as a count and the wonder isn't ranked. Otherwise 2 wins from 2 builds would
// show as 100%.
export const WONDER_MIN_GAMES = 20;

export interface WonderGroup {
	// Null for a wonder missing from the baked prereq table, such as one from a
	// mod.
	level: string | null;
	rows: WonderRow[];
	// The win rate over every build at this level. Null with fewer than
	// WONDER_MIN_GAMES builds.
	winRate: number | null;
}

// How a wonder's build order compares with the others of its level, earliest
// first. These are words because players read S to D as how strong a wonder is.
export const BUILD_ORDERS = [
	"Usually first",
	"Often first",
	"No clear order",
	"Often later",
	"Usually later",
] as const;
export type BuildOrder = (typeof BUILD_ORDERS)[number];

// The label comes from the 95% range. These samples are too small to separate 51%
// from 49%, so a wonder whose range includes 50% has no clear order. Null with too
// few games to rank.
export function wonderBuildOrder(row: WonderRow): BuildOrder | null {
	if (
		row.first_low === null ||
		row.first_high === null ||
		row.first_games < WONDER_MIN_GAMES
	)
		return null;
	if (row.first_low > 0.7) return "Usually first";
	if (row.first_low > 0.5) return "Often first";
	if (row.first_high < 0.3) return "Usually later";
	if (row.first_high < 0.5) return "Often later";
	return "No clear order";
}

function ranked(row: WonderRow): boolean {
	return wonderBuildOrder(row) !== null;
}

// One group per culture level, in the order the game unlocks them. Ranked wonders
// are sorted by build-order rate. Wonders with too few games to rank come after
// them, sorted by number of builds.
export function wonderGroups(rows: WonderRow[]): WonderGroup[] {
	return [...CULTURE_LEVELS, null]
		.map((level) => {
			const group = rows
				.filter((r) => r.culture_prereq === level)
				.sort(
					(a, b) =>
						Number(ranked(b)) - Number(ranked(a)) ||
						(ranked(a) ? (b.first_rate ?? 0) - (a.first_rate ?? 0) : 0) ||
						b.built - a.built ||
						improvementDisplayName(a.wonder).localeCompare(
							improvementDisplayName(b.wonder),
						),
				);
			const built = group.reduce((n, r) => n + r.built, 0);
			const wins = group.reduce((n, r) => n + r.wins, 0);
			return {
				level,
				rows: group,
				winRate: built >= WONDER_MIN_GAMES ? wins / built : null,
			};
		})
		.filter((g) => g.rows.length > 0);
}
