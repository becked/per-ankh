// The swing selector (issue #406), run against the Worker's generated copy —
// the frontend source is pinned to it byte-for-byte by momentum-mirror.test.ts.
// Curves here are hand-built: `p` per scored turn from T2, with all of the
// log-odds in the growth dimension so a leg's share is easy to state.
import { describe, expect, it } from "vitest";
import type { MomentumCurve } from "./momentum";
import {
	LASTING_LEAD_TURNS,
	leadRuns,
	MAX_SWINGS,
	momentumSwings,
	SWING_HOLD,
	SWING_SPAN,
} from "./momentum-swings";

const DIMS = ["growth", "orders", "science", "eco", "mil"] as const;

function curveOf(ps: readonly number[]): MomentumCurve {
	return {
		dims: DIMS,
		points: ps.map((p, i) => {
			const logOdds = Math.round(Math.log(p / (1 - p)) * 100) / 100;
			return {
				turn: i + 2,
				p,
				lv: [logOdds, 0, 0, 0, 0],
				ch: [0, 0, 0, 0, 0],
				raw: [0, 0, 0, 0, 0],
				sa: [0, 0, 0, 0],
				sb: [0, 0, 0, 0],
			};
		}),
	};
}

// Each level held for two scored turns, so every turn-back holds.
const held = (levels: readonly number[]): number[] =>
	levels.flatMap((p) => [p, p]);

const ends = (curve: MomentumCurve): [number, number][] =>
	momentumSwings(curve).map((s) => [s.startTurn, s.endTurn]);

// `n` points rising 0.002 a turn from `from`.
const drift = (from: number, n: number): number[] =>
	Array.from({ length: n }, (_, k) => from + 0.002 * k);

describe("momentumSwings — legs", () => {
	it("finds none on a curve that never moves 15 points from its first point and holds there", () => {
		expect(momentumSwings(curveOf([0.5, 0.6, 0.38, 0.62, 0.5]))).toEqual([]);
		// 0.7 is 20 points up, but the next point is back at 0.5.
		expect(momentumSwings(curveOf([0.5, 0.7, 0.5, 0.52]))).toEqual([]);
	});

	it("runs one leg to the extreme of a one-way move", () => {
		expect(ends(curveOf([0.5, 0.55, 0.6, 0.7, 0.8]))).toEqual([[2, 6]]);
	});

	it("starts the first leg where its move began", () => {
		// The curve drifts down to 0.42 at T5 before the rise to 0.8.
		expect(ends(curveOf([0.5, 0.45, 0.55, 0.42, 0.6, 0.8]))).toEqual([[5, 7]]);
	});

	it(`starts a new leg at the running extreme after a 15-point turn-back held ${SWING_HOLD} turns`, () => {
		// Up to 0.8 at T5, down to 0.4 at T8, up to 0.75 at T11.
		const curve = curveOf([0.5, 0.6, 0.7, 0.8, 0.7, 0.6, 0.4, 0.45, 0.7, 0.75]);
		expect(ends(curve)).toEqual([
			[2, 5],
			[5, 8],
			[8, 11],
		]);
	});

	it("keeps a turn-back that lasts one turn inside its leg", () => {
		// 0.8 → 0.6 is 20 points, but 0.82 follows it.
		expect(ends(curveOf([0.5, 0.7, 0.75, 0.8, 0.6, 0.82, 0.9]))).toEqual([
			[2, 8],
		]);
	});

	it("ends a leg at a turn-back on the curve's last point", () => {
		expect(ends(curveOf([0.5, 0.7, 0.8, 0.6]))).toEqual([
			[2, 4],
			[4, 5],
		]);
	});

	it("ends the last leg at its extreme, not at the final point", () => {
		// The curve peaks at T5 and gives back 8 points by the end.
		expect(ends(curveOf([0.5, 0.6, 0.7, 0.8, 0.75, 0.72]))).toEqual([[2, 5]]);
	});

	it("carries each end's p and the share of the move per dimension", () => {
		const [swing] = momentumSwings(curveOf([0.5, 0.6, 0.8]));
		expect(swing.pStart).toBe(0.5);
		expect(swing.pEnd).toBe(0.8);
		expect(swing.startIndex).toBe(0);
		expect(swing.endIndex).toBe(2);
		// logit(0.8) − logit(0.5), all of it growth.
		expect(swing.share).toEqual([1.39, 0, 0, 0, 0]);
	});
});

describe("momentumSwings — stretches", () => {
	it(`splits a leg longer than ${SWING_SPAN} turns at its steepest stretch, and lets the rest compete`, () => {
		// One leg from T2 to T27: 40 points by T4, 4 more by T24, then 26 more
		// by T27. The largest move over 15 turns is T2 → T17.
		const ps = [0.2, 0.4, ...drift(0.6, 21), 0.7, 0.8, 0.9];
		expect(ends(curveOf(ps))).toEqual([
			[2, 17],
			[17, 27],
		]);
	});

	it("drops what is left of a leg when it moves less than 15 points", () => {
		// T17 to the leg's end at T24 moves 1.4 points.
		const ps = [0.2, 0.4, ...drift(0.6, 21)];
		expect(ends(curveOf(ps))).toEqual([[2, 17]]);
	});

	it("never reports a turn-back inside a leg as a stretch", () => {
		// The 22.6-point drop at T18 lasts one turn, so it stays inside the leg.
		// What is left after T17 is split in the leg's direction: T17 → T18
		// moves against it and is dropped.
		const ps = [0.2, 0.4, ...drift(0.6, 14), 0.4, ...drift(0.63, 15)];
		const swings = momentumSwings(curveOf(ps));
		expect(swings.map((s) => [s.startTurn, s.endTurn])).toEqual([
			[2, 17],
			[18, 33],
		]);
		expect(swings.every((s) => s.pEnd > s.pStart)).toBe(true);
	});
});

describe("momentumSwings — selection", () => {
	it(`keeps the ${MAX_SWINGS} largest moves and returns them in turn order`, () => {
		// Seven legs, never below 50%: 17, 20, 40, 36, 18, 24 and 32 points.
		const ps = held([0.55, 0.72, 0.52, 0.92, 0.56, 0.74, 0.5, 0.82]);
		expect(ends(curveOf(ps))).toEqual([
			[4, 6],
			[6, 8],
			[8, 10],
			[10, 12],
			[12, 14],
			[14, 16],
		]);
	});

	it("puts the stretch holding the final lasting lead change in last place", () => {
		// Six legs of 43 to 45 points below 50%, then 19 points down and a
		// 25-point rise that crosses 50% at T18 and stays above to the end.
		const ps = held([0.45, 0.02, 0.47, 0.03, 0.48, 0.04, 0.49, 0.3, 0.55]);
		const swings = momentumSwings(curveOf(ps));
		expect(swings).toHaveLength(MAX_SWINGS);
		expect(swings[MAX_SWINGS - 1]).toMatchObject({
			startTurn: 16,
			endTurn: 18,
			leadChange: true,
		});
		// It displaced the smallest of the six, the first (T3 → T4).
		expect(ends(curveOf(ps))).toEqual([
			[4, 6],
			[6, 8],
			[8, 10],
			[10, 12],
			[12, 14],
			[16, 18],
		]);
	});

	it("flags no stretch when the curve never crosses 50%", () => {
		const ps = held([0.7, 0.52, 0.9]);
		const swings = momentumSwings(curveOf(ps));
		expect(swings.length).toBeGreaterThan(0);
		expect(swings.some((s) => s.leadChange)).toBe(false);
	});
});

describe("leadRuns", () => {
	it(`starts a run only where the other side's lead holds ${LASTING_LEAD_TURNS} scored turns, or to the end`, () => {
		// Crossings at T3 and T5 are undone within five turns. The one at T7
		// holds through T11, and the one at T12 holds to the end of the curve.
		const ps = [
			0.42, 0.58, 0.6, 0.45, 0.4, 0.62, 0.64, 0.66, 0.68, 0.7, 0.4, 0.45,
		];
		expect(leadRuns(curveOf(ps))).toEqual([
			{ aAhead: false, startTurn: 2, endTurn: 6 },
			{ aAhead: true, startTurn: 7, endTurn: 11 },
			{ aAhead: false, startTurn: 12, endTurn: 13 },
		]);
	});

	it("gives one run to a curve that never changes leader", () => {
		expect(leadRuns(curveOf([0.6, 0.55, 0.7]))).toEqual([
			{ aAhead: true, startTurn: 2, endTurn: 4 },
		]);
	});
});
