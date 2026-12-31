// Works out which wonders get built first, and the 95% range of a rate.
//
// Late wonders are built less often because fewer games last long enough, so a
// count of builds doesn't show which wonders players prefer. This compares two
// wonders of the same culture level in the same game. A city at that level can
// start either one (Tile.canHaveImprovement, Tile.cs:5809, tests
// meCulturePrereq).
//
// A wonder counts as open even if the player had no tile for it.
// Tile.isImprovementValid (Tile.cs:5615) limits some wonders to certain tiles,
// such as a coast.

import type { Nullable } from "./types";

// One game's wonders of one culture level that the focal players could build.
export interface WonderField {
	// The wonders the focal players could have built.
	open: readonly string[];
	// Wonder → the turn a focal player finished it. Absent when nobody did.
	builtTurn: ReadonlyMap<string, number>;
}

export interface BuildOrderTally {
	// Games where this wonder was compared with at least one other.
	games: number;
	// Comparisons, and the ones where this wonder came first.
	compared: number;
	first: number;
}

// Compares each pair of open wonders. The one finished earlier comes first, and
// a wonder that was built comes before one that wasn't. A pair is skipped when
// neither was built or both were finished on the same turn.
export function tallyBuildOrder(
	fields: Iterable<WonderField>,
): Map<string, BuildOrderTally> {
	const out = new Map<string, BuildOrderTally>();
	for (const { open, builtTurn } of fields) {
		const seen = new Set<string>();
		const record = (wonder: string, first: boolean) => {
			const t = out.get(wonder) ?? { games: 0, compared: 0, first: 0 };
			t.compared += 1;
			if (first) t.first += 1;
			if (!seen.has(wonder)) t.games += 1;
			seen.add(wonder);
			out.set(wonder, t);
		};
		for (let i = 0; i < open.length; i++) {
			for (let j = i + 1; j < open.length; j++) {
				const a = builtTurn.get(open[i]) ?? Infinity;
				const b = builtTurn.get(open[j]) ?? Infinity;
				if (a === b) continue;
				record(open[i], a < b);
				record(open[j], b < a);
			}
		}
	}
	return out;
}

// The 95% Wilson score interval for a rate over `n` games. The normal interval
// can go below 0 or above 1, and it has no width at 0% and 100%, which are
// common rates in small samples.
export function wilsonInterval(
	rate: Nullable<number>,
	n: number,
): { low: Nullable<number>; high: Nullable<number> } {
	if (rate === null || n === 0) return { low: null, high: null };
	const z = 1.96;
	const d = 1 + (z * z) / n;
	const mid = (rate + (z * z) / (2 * n)) / d;
	const half =
		(z * Math.sqrt((rate * (1 - rate)) / n + (z * z) / (4 * n * n))) / d;
	return { low: Math.max(0, mid - half), high: Math.min(1, mid + half) };
}
