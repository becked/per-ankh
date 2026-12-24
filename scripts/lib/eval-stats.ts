// The statistics both Clef threshold evals set their thresholds with (npm run
// eval:screenshots and npm run eval:articles).
//
// A threshold sits at the extreme a legitimate class reached, moved by a
// margin. Each eval decides which extreme and which direction; the arithmetic
// is shared here.

export function mean(values: number[]): number {
	return values.reduce((a, b) => a + b, 0) / values.length;
}

export function range(values: number[]): number {
	return Math.max(...values) - Math.min(...values);
}

export interface ClassStats {
	n: number;
	min: number;
	median: number;
	max: number;
}

export function stats(values: number[]): ClassStats | null {
	if (values.length === 0) return null;
	const sorted = [...values].sort((a, b) => a - b);
	const mid = Math.floor(sorted.length / 2);
	return {
		n: sorted.length,
		min: sorted[0],
		median:
			sorted.length % 2 === 1
				? sorted[mid]
				: (sorted[mid - 1] + sorted[mid]) / 2,
		max: sorted[sorted.length - 1],
	};
}

// Rounded to a hundredth, so a printed threshold is a number an operator can
// read off and type in. Each eval picks the direction that keeps its
// legitimate class passing, and stays inside (0, 1).
export function ceilTo2(x: number): number {
	return Math.min(0.99, Math.ceil(x * 100) / 100);
}
export function floorTo2(x: number): number {
	return Math.max(0.01, Math.floor(x * 100) / 100);
}

// The floor under the margin between the extreme a legitimate class reached
// and the threshold set from it. Clef is not deterministic: two clef-flash
// runs over byte-identical screenshots moved contains_gore's legitimate
// maximum by 0.034 and is_old_world's minimum by 0.187. With --repeat the
// margin is the largest movement observed on the question; one pass measures
// none, so it gets this.
export const MIN_MARGIN = 0.05;

// `spreads` is each file's observed range on one question across the repeats.
export function marginFor(spreads: number[]): number {
	return Math.max(MIN_MARGIN, ...spreads);
}
