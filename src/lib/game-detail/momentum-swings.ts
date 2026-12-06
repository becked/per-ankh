// The swing selector: a duel's turning points, picked from its momentum curve
// (issue #406). The Worker's model-written summary (cloud/src/momentum-summary/)
// is its first consumer, and the curve's markers (#388) will read the same
// picks.
//
// The source of truth: the Worker's copy at cloud/src/momentum-swings.ts is
// GENERATED from this file (`npm run bake:momentum -- --mirror-only`, through
// scripts/momentum-mirror.ts), and a regeneration test pins it byte-for-byte.
//
// A swing is a LEG of the curve: the run of `p` from one local extreme to the
// next. A leg ends, and the next one starts, at its running extreme once the
// curve has turned back SWING_REVERSAL from it and stayed that far back for
// SWING_HOLD scored turns. The curve's end counts as staying, so a turn-back in
// the last SWING_HOLD − 1 points still ends a leg. The first leg's direction is
// set the same way, by the curve moving SWING_REVERSAL from its first point and
// holding there; the leg then starts where that move began, the opposite
// extreme before its end, so it does not open with the turns the curve spent
// going nowhere. That moves the first leg's start in 45 of the 54 games where
// it is selected, by a median of 5 turns (maximum 32). The last leg ends at
// its running extreme, so a final retrace that does not end a leg belongs to
// none. Legs are maximal, and neighbours run in opposite directions, so there
// is nothing to merge. Every leg moves at least SWING_REVERSAL.
//
// Legs rather than single-turn moves, measured over the 58 two-human saves of
// the 100 in test-data/saves/: of 348 top-six single-turn moves, 113 were more
// than half undone three turns later and 48 pairs were a one-turn spike and its
// reversal. A median game has 3 legs (90th percentile 7, maximum 11), and
// every game has at least one; 16 have exactly one. A selected leg moves a
// median of 40.0 points over a median of 12 turns.
//
// Ranked by the change in probability, not in log-odds: ranked by log-odds, 33
// of 348 single-turn picks moved the curve under 2 points.
//
// A LASTING LEAD CHANGE is a crossing of 50% after which the new leader stays
// ahead for LASTING_LEAD_TURNS scored turns, the crossing turn included, or to
// the end of the curve if it ends sooner. Each selected leg says whether it
// holds one. The leg holding the FINAL one is always selected. Nothing reverses
// the curve's last crossing, so the final lasting lead change is always that
// crossing. 55 of the 58 games have one. It falls in a top-six leg in 53, so
// the rule moves a leg in 1, and in 1 it falls before the first leg's start.
// No other crossing is selected for being one: there are 407 crossings in the
// 58 games, more than six in 26 of them.
//
// "Or to the end of the curve" decides which crossing is the final one in 7
// games. Requiring five turns even when the curve ends sooner names, in all 7,
// an earlier change of leader that the last crossing undid.
//
// The lasting lead changes also give the headline its runs of who was ahead
// (leadRuns): a run ends only where the other side takes a lasting lead.

import type { MomentumCurve, MomentumPoint } from "./momentum";

/** The turn-back, in probability, that ends a leg. At 8 points, 63 of 218
 * neighbouring picks ran the same direction: one stretch split at small dips,
 * as the comeback of REqdi0kCMnXeokYnFx1wy (T95–T117) split into seven legs at
 * dips of 9.6, 11.4 and 13.0 points. At 15 points with SWING_HOLD, 8 of 140
 * do. 20 points without a hold picks that game's legs too, but leaves the 24
 * games past T80 a median of 3 picks against 5. */
export const SWING_REVERSAL = 0.15;
/** Scored turns a turn-back has to stay SWING_REVERSAL back to end a leg. At
 * 15 points with no hold, a one-turn spike ends two legs: 27 of 200
 * neighbouring picks ran the same direction, and 30 picks spanned two turns or
 * fewer. Holding two turns makes those 8 of 140 and 11. */
export const SWING_HOLD = 2;
/** How many legs are selected, largest first. Every leg moves at least
 * SWING_REVERSAL, so this is the only limit: 9 games have more legs than 6,
 * and 13 more than 5. */
export const MAX_SWINGS = 6;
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
	// Whether point i is SWING_REVERSAL back from point `from` against a run
	// going `dir`, and stays there for SWING_HOLD points or to the curve's end.
	const back = (i: number, from: number, dir: number): boolean =>
		(points[from].p - points[i].p) * dir >= SWING_REVERSAL;
	const held = (i: number, from: number, dir: number): boolean => {
		const last = Math.min(i + SWING_HOLD, points.length) - 1;
		for (let j = i; j <= last; j++) if (!back(j, from, dir)) return false;
		return true;
	};
	const legs: [number, number][] = [];
	let dir = 0;
	let pivot = 0;
	let ext = 0;
	for (let i = 1; i < points.length; i++) {
		const v = points[i].p;
		if (dir === 0) {
			// A rise from the first point is a turn-back against a fall.
			if (held(i, 0, -1)) {
				dir = 1;
				ext = i;
			} else if (held(i, 0, 1)) {
				dir = -1;
				ext = i;
			}
		} else if (dir > 0 ? v > points[ext].p : v < points[ext].p) {
			ext = i;
		} else if (held(i, ext, dir)) {
			legs.push([pivot, ext]);
			pivot = ext;
			ext = i;
			dir = -dir;
		}
	}
	if (dir !== 0) legs.push([pivot, ext]);
	if (legs.length > 0) {
		// The first leg starts where its move began: its last point at the
		// opposite extreme before its end.
		const [, end] = legs[0];
		const up = points[end].p > points[0].p;
		let start = 0;
		for (let i = 1; i < end; i++) {
			if (up ? points[i].p <= points[start].p : points[i].p >= points[start].p)
				start = i;
		}
		legs[0] = [start, end];
	}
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
 * `p` most, with the leg holding the final lasting lead change in last place
 * when it is not already among them. Fewer when the curve has fewer legs, and
 * none when it never moves SWING_REVERSAL from its first point and holds there.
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

export interface LeadRun {
	/** Whether side `a` is ahead over the run. */
	aAhead: boolean;
	startTurn: number;
	endTurn: number;
}

/**
 * Who was ahead over the whole curve, as runs: the first point's leader, then
 * a new run at each lasting lead change that hands the lead to the other side.
 * A lead held fewer than LASTING_LEAD_TURNS scored turns stays inside the run
 * around it.
 */
export function leadRuns(curve: MomentumCurve): LeadRun[] {
	const { points } = curve;
	const runs: LeadRun[] = [
		{
			aAhead: aLeads(points[0]),
			startTurn: points[0].turn,
			endTurn: points[points.length - 1].turn,
		},
	];
	for (const i of lastingLeadChanges(points)) {
		const current = runs[runs.length - 1];
		if (aLeads(points[i]) === current.aAhead) continue;
		current.endTurn = points[i - 1].turn;
		runs.push({
			aAhead: aLeads(points[i]),
			startTurn: points[i].turn,
			endTurn: points[points.length - 1].turn,
		});
	}
	return runs;
}
