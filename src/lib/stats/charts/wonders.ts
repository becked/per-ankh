// Wonders tab: the rows and tiers WondersStatsPanel draws. Relative imports
// only, so cloud's unit tests can import it.

import { CULTURE_LEVELS } from "../../generated/wonders";
import { improvementDisplayName } from "../../utils/game-names";
import type { ChartBundleCore } from "../types";

export type WonderRow = ChartBundleCore["wonderStats"][number];

// Fewest games a percentage is drawn from. Under it a win rate prints as a count
// and the wonder isn't ranked, because 2 wins from 2 builds would otherwise
// read as the best wonder on the page.
export const WONDER_MIN_GAMES = 20;

export interface WonderGroup {
	// Null for a wonder the baked prereq table doesn't carry — a mod, or new
	// content since the last bake.
	level: string | null;
	rows: WonderRow[];
	// The win rate over every build at this level, the rate each of its
	// wonders is read against. Null under WONDER_MIN_GAMES builds.
	winRate: number | null;
}

export const WONDER_TIERS = ["S", "A", "B", "C", "D"] as const;
export type WonderTier = (typeof WONDER_TIERS)[number];

// The tier of a wonder's build order, from its whole 95% range rather than its
// rate: 51% and 49% are a tie on any sample this size, so a wonder leaves B only
// when its range clears 50%. Null with too few games to rank.
export function wonderTier(row: WonderRow): WonderTier | null {
	if (
		row.first_low === null ||
		row.first_high === null ||
		row.first_games < WONDER_MIN_GAMES
	)
		return null;
	if (row.first_low > 0.7) return "S";
	if (row.first_low > 0.5) return "A";
	if (row.first_high < 0.3) return "D";
	if (row.first_high < 0.5) return "C";
	return "B";
}

function ranked(row: WonderRow): boolean {
	return wonderTier(row) !== null;
}

// One group per culture level, in the order the game unlocks them. Within one,
// the wonder built first most often leads, and those with too few games to rank
// follow by how often they're built.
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
