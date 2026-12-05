// The swing selector (issue #406), run against the Worker's generated copy —
// the frontend source is pinned to it byte-for-byte by momentum-mirror.test.ts.
// Curves here are hand-built: `p` per scored turn from T2, with all of the
// log-odds in the growth dimension so a leg's share is easy to state.
import { describe, expect, it } from "vitest";
import type { MomentumCurve } from "./momentum";
import {
	LASTING_LEAD_TURNS,
	MAX_SWINGS,
	momentumSwings,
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

const ends = (curve: MomentumCurve): [number, number][] =>
	momentumSwings(curve).map((s) => [s.startTurn, s.endTurn]);

describe("momentumSwings — legs", () => {
	it("finds none on a curve that never moves 8 points from its first point", () => {
		expect(momentumSwings(curveOf([0.5, 0.55, 0.43, 0.57, 0.5]))).toEqual([]);
	});

	it("runs one leg from the first point to the extreme of a one-way move", () => {
		expect(ends(curveOf([0.5, 0.55, 0.6, 0.7, 0.8]))).toEqual([[2, 6]]);
	});

	it("starts a new leg at the running extreme after an 8-point reversal", () => {
		// Up to 0.8 at T5, down to 0.4 at T8, up to 0.7 at T10.
		const curve = curveOf([0.5, 0.6, 0.7, 0.8, 0.7, 0.6, 0.4, 0.5, 0.7]);
		expect(ends(curve)).toEqual([
			[2, 5],
			[5, 8],
			[8, 10],
		]);
	});

	it("keeps a retrace under 8 points inside its leg", () => {
		// 0.7 → 0.63 is a 7-point dip, so the rise to 0.85 is one leg.
		expect(ends(curveOf([0.5, 0.7, 0.63, 0.85]))).toEqual([[2, 5]]);
	});

	it("ends the last leg at its extreme, not at the final point", () => {
		// The curve peaks at T5 and gives back 5 points by the end.
		expect(ends(curveOf([0.5, 0.6, 0.7, 0.8, 0.77, 0.75]))).toEqual([[2, 5]]);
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

describe("momentumSwings — selection", () => {
	it(`keeps the ${MAX_SWINGS} largest moves and returns them in turn order`, () => {
		// Seven legs, never below 50%: 10, 12, 40, 36, 14, 16 and 32 points.
		const ps = [0.55, 0.65, 0.53, 0.93, 0.57, 0.71, 0.55, 0.87];
		expect(ends(curveOf(ps))).toEqual([
			[4, 5],
			[5, 6],
			[6, 7],
			[7, 8],
			[8, 9],
		]);
	});

	it("puts the leg holding the final lasting lead change in fifth place", () => {
		// The first leg (0.45 → 0.62, 17 points) crosses 50% and the curve
		// stays above it to the end. Five of the other six legs are larger.
		const ps = [0.45, 0.62, 0.52, 0.92, 0.6, 0.95, 0.62, 0.97];
		const swings = momentumSwings(curveOf(ps));
		expect(swings).toHaveLength(MAX_SWINGS);
		expect(swings[0]).toMatchObject({
			startTurn: 2,
			endTurn: 3,
			leadChange: true,
		});
		// It displaced the smallest of those five (0.92 → 0.6, T5 → T6).
		expect(ends(curveOf(ps))).toEqual([
			[2, 3],
			[4, 5],
			[6, 7],
			[7, 8],
			[8, 9],
		]);
	});

	it(`counts a lead change as lasting once the new leader holds ${LASTING_LEAD_TURNS} scored turns`, () => {
		// Crossings at T3 and T5 are undone within five turns. The one at T7
		// holds through T11, and the one at T12 holds to the end of the curve.
		const ps = [
			0.42, 0.58, 0.6, 0.45, 0.4, 0.62, 0.64, 0.66, 0.68, 0.7, 0.4, 0.45,
		];
		const swings = momentumSwings(curveOf(ps));
		expect(swings.map((s) => [s.startTurn, s.endTurn, s.leadChange])).toEqual([
			[2, 4, false],
			[4, 6, false],
			[6, 11, true],
			[11, 12, true],
		]);
	});

	it("flags no leg when the curve never crosses 50%", () => {
		const ps = [0.7, 0.55, 0.85, 0.6, 0.9];
		expect(momentumSwings(curveOf(ps)).some((s) => s.leadChange)).toBe(false);
	});
});
