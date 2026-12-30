// Which wonders get built first, and the range around a rate drawn from a
// small sample.
//
// A count of builds can't say which wonders players want most: a late wonder is
// built less often because fewer games get that far. Comparing two wonders of
// the same culture level inside one game removes that, because a city that has
// reached the level can start either.
//
// "Open" doesn't check for a tile. Tile.isImprovementValid (Tile.cs:5615) also
// limits where a wonder can stand, such as on a coast or in a holy city's
// territory, so a wonder can come second because its player had no place for it.

import type { Nullable } from "./types";

// One game's wonders of one culture level that the focal players could build.
export interface WonderField {
	// Every wonder that was open to them.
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

// Compare each pair of open wonders. The one finished earlier comes first, and
// a wonder that was built comes before one that never was. A pair nobody built,
// or finished on the same turn, says nothing about order and is left out.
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

// The 95% Wilson score interval for a rate over `n` games. Chosen over the
// plain normal interval because it stays inside 0–1 and keeps a width at 0%
// and 100%, which small samples reach often.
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
