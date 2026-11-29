// The swing selector: a duel's turning points, picked from its momentum curve
// (issue #406). The Worker's model-written summary (cloud/src/momentum-summary/)
// is its first consumer, and the curve's markers (#388) read the same picks.
//
// The source of truth: the Worker's copy at cloud/src/momentum-swings.ts is
// GENERATED from this file (`npm run bake:momentum -- --mirror-only`, through
// scripts/momentum-mirror.ts), and a regeneration test pins it byte-for-byte.
//
// A swing is a LEG of the curve: the run of `p` from one local extreme to the
// next. The first leg starts at the curve's first point, and its direction is
// set once the curve has moved SWING_REVERSAL from that point. A leg ends, and
// the next one starts, at its running extreme once the curve has reversed
// SWING_REVERSAL from it. The last leg ends at its running extreme, so a final
// retrace smaller than the threshold belongs to no leg. Legs are maximal, and
// neighbours run in opposite directions, so there is nothing to merge.
//
// Legs rather than single-turn moves, measured over the 72 two-human saves of
// the 116 in test-data/saves/ at PARSER_VERSION 2.31.0: of 360 top-five
// single-turn moves, 106 were more than half undone three turns later and 44
// pairs were a one-turn spike and its reversal. A median game has 12 legs (90th
// percentile 25, maximum 30); a selected leg moves a median of 29.3 points over
// a median of 6 turns. One game has a single leg and one has none.
//
// Ranked by the change in probability, not in log-odds: ranked by log-odds, 34
// of 360 single-turn picks moved the curve under 2 points.
//
// A LASTING LEAD CHANGE is a crossing of 50% after which the new leader stays
// ahead for LASTING_LEAD_TURNS scored turns, the crossing turn included, or to
// the end of the curve if it ends sooner. Each selected leg says whether it
// holds one. The leg holding the FINAL one is always selected. Nothing reverses
// the curve's last crossing, so the final lasting lead change is always that
// crossing. 65 of the 72 games have one, and it falls in a top-five leg in 61,
// so the rule moves a leg in 4. No other crossing is selected for being one:
// there are 533 crossings in the 72 games, more than five in 39 of them.
//
// "Or to the end of the curve" is what reproduces those figures. Requiring five
// turns even when the curve ends sooner puts it in a top-five leg in 62 games
// instead, and it then names an earlier change that the last crossing undid.

import type { MomentumCurve, MomentumPoint } from "./momentum";

/** The reversal, in probability, that ends a leg. 5, 10 and 12 points put the
 * final lasting lead change in a top-five leg in 57, 60 and 61 of 65 games. */
export const SWING_REVERSAL = 0.08;
/** How many legs are selected. */
export const MAX_SWINGS = 5;
/** Scored turns a new leader has to hold for a crossing to be lasting. */
export const LASTING_LEAD_TURNS = 5;

export interface MomentumSwing {
	/** Indexes into `curve.points` of the leg's two ends. */
	startIndex: number;
	endIndex: number;
	startTurn: number;
	endTurn: number;
	/** P(`a` wins) at each end. */
	pStart: number;
	pEnd: number;
	/**
	 * Each dimension's share of the move, `curve.dims` order, in log-odds: `lv`
	 * at the end minus `lv` at the start, which is the sum of `ch` over the
	 * leg (docs/momentum-model.md §8). Positive is toward `a`.
	 */
	share: number[];
	/** Whether a lasting lead change falls inside the leg. */
	leadChange: boolean;
}

// [startIndex, endIndex] of every leg, in order.
function legsOf(points: readonly MomentumPoint[]): [number, number][] {
	const legs: [number, number][] = [];
	let dir = 0;
	let pivot = 0;
	let ext = 0;
	for (let i = 1; i < points.length; i++) {
		const v = points[i].p;
		if (dir === 0) {
			if (v - points[0].p >= SWING_REVERSAL) {
				dir = 1;
				ext = i;
			} else if (points[0].p - v >= SWING_REVERSAL) {
				dir = -1;
				ext = i;
			}
		} else if (dir > 0 ? v > points[ext].p : v < points[ext].p) {
			ext = i;
		} else if (Math.abs(v - points[ext].p) >= SWING_REVERSAL) {
			legs.push([pivot, ext]);
			pivot = ext;
			ext = i;
			dir = -dir;
		}
	}
	if (dir !== 0) legs.push([pivot, ext]);
	return legs;
}

// `a` leads at p ≥ 0.5, as the panel's header reads it.
const aLeads = (pt: MomentumPoint): boolean => pt.p >= 0.5;

// The indexes of the points where a lasting lead change lands, in order.
function lastingLeadChanges(points: readonly MomentumPoint[]): number[] {
	const out: number[] = [];
	for (let i = 1; i < points.length; i++) {
		const leader = aLeads(points[i]);
		if (leader === aLeads(points[i - 1])) continue;
		const last = Math.min(i + LASTING_LEAD_TURNS - 1, points.length - 1);
		let holds = true;
		for (let j = i + 1; j <= last && holds; j++) {
			holds = aLeads(points[j]) === leader;
		}
		if (holds) out.push(i);
	}
	return out;
}

// A point index falls inside the leg that moves the curve onto it.
const inside = ([s, e]: [number, number], i: number): boolean =>
	i > s && i <= e;

/**
 * The curve's turning points, in turn order: the MAX_SWINGS legs that move
 * `p` most, with the leg holding the final lasting lead change in fifth place
 * when it is not already among them. Fewer when the curve has fewer legs, and
 * none when it never moves SWING_REVERSAL from its first point.
 */
export function momentumSwings(curve: MomentumCurve): MomentumSwing[] {
	const { points } = curve;
	const legs = legsOf(points);
	const move = ([s, e]: [number, number]): number =>
		Math.abs(points[e].p - points[s].p);
	// Array.prototype.sort is stable, so equal moves keep turn order.
	const chosen = legs
		.map((leg, k) => ({ k, move: move(leg) }))
		.sort((x, y) => y.move - x.move)
		.slice(0, MAX_SWINGS)
		.map((r) => r.k);
	const lasting = lastingLeadChanges(points);
	const final = lasting.at(-1);
	const holder =
		final == null ? -1 : legs.findIndex((leg) => inside(leg, final));
	if (holder >= 0 && !chosen.includes(holder)) {
		chosen[MAX_SWINGS - 1] = holder;
	}
	return chosen
		.sort((x, y) => x - y)
		.map((k) => {
			const [s, e] = legs[k];
			const start = points[s];
			const end = points[e];
			return {
				startIndex: s,
				endIndex: e,
				startTurn: start.turn,
				endTurn: end.turn,
				pStart: start.p,
				pEnd: end.p,
				// `+ 0` folds IEEE −0 into 0, as the scorer does for lv and ch.
				share: end.lv.map(
					(v, j) => Math.round((v - start.lv[j]) * 100) / 100 + 0,
				),
				leadChange: lasting.some((i) => inside(legs[k], i)),
			};
		});
}
