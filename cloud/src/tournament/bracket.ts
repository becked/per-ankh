// Championship bracket construction.
//
// Input: a flat list of qualifier slot IDs in ranked order (seed 1 first).
// Output: a list of round-1 matches, with byes for non-power-of-2 counts.
//
// Bracket size = next power of 2 ≥ qualifierCount. Phantom seeds
// (qualifierCount+1..bracketSize) cause their R1 opponent to receive a
// bye (status='bye', winner_slot_id=slot_a_id at insert time).
//
// Seeding follows standard 1-vs-N tournament order: (1, N), (2, N-1), ...
// arranged so adjacent R1 matches feed into the same R2 match. This means
// the top seed gets the lowest real opponent in R1 (often a bye), and the
// top two seeds can only meet in the final.
//
// Later rounds pair adjacent winners: the winner of match 2i-1 faces the
// winner of match 2i (`readyChampionshipMatches`). That works for any R1
// pairing order, including standard 1-vs-N.
//
// Every match lists the better seed first: seat A holds the lower
// championship_seed number. The player in seat B chooses nation pick order or
// turn order, so the pick choice goes to the worse seed. Round 1 gets this
// order from standardBracketPairs. Later rounds sort each pair by seed,
// because bracket position does not decide it: the winner of an odd-numbered
// match can hold the higher seed number of the two.

import type { Phase } from "./types";

export function largestPowerOfTwoAtLeast(n: number): number {
	if (n < 1) return 1;
	let p = 1;
	while (p < n) p *= 2;
	return p;
}

export interface ChampionshipMatchTemplate {
	match_index: number; // 1-based within round
	seed_a: number;
	seed_b: number;
	is_bye: boolean; // seed_b is a phantom; seed_a auto-advances
}

export interface ChampionshipRound1 {
	bracket_size: number;
	bye_count: number;
	matches: ChampionshipMatchTemplate[];
}

// Build standard tournament seed pairings for a power-of-2 bracket.
// For N=2: [(1, 2)].
// For N=4: [(1, 4), (2, 3)] — top seed meets bottom seed; second meets third.
// For N=8: [(1, 8), (4, 5), (2, 7), (3, 6)] — top half then bottom half.
// Recurrence: for each pair (a, b) at size N/2, emit (a, N+1-a), (b, N+1-b)
// at size N. Yields the order where adjacent R1 matches feed into the same
// R2 match.
export function standardBracketPairs(n: number): Array<[number, number]> {
	if (n < 2 || (n & (n - 1)) !== 0) {
		throw new Error(`Bracket size must be a power of 2 ≥ 2; got ${n}`);
	}
	if (n === 2) return [[1, 2]];
	const half = standardBracketPairs(n / 2);
	const result: Array<[number, number]> = [];
	for (const [a, b] of half) {
		result.push([a, n + 1 - a]);
		result.push([b, n + 1 - b]);
	}
	return result;
}

// Nudge a seed order so two players who met in Swiss can't meet again before
// the semifinals, i.e. don't land in the same quarter of the bracket.
//
// Why only small moves: the seed order is earned, so the fix may only swap
// two adjacent seeds in the same group (the caller's `groupOf`, a record), and
// each seed moves at most one place. Among the swap sets allowed, the one with
// the fewest early rematches wins, then the one with the fewest swaps. Ties go
// to the first found, and the search tries the lowest seeds' swaps first, so
// between two equally small fixes the top of the bracket stays put. Brackets under 8
// have no quarter to protect (their first round is the semifinal), so the
// order comes back unchanged.
//
// The search branches on the first remaining early rematch: swap either
// player up or down a place, or accept it. A rematch can only be undone by
// moving one of its two players, so those branches cover every swap set, and
// counting an accepted rematch as a cost is a valid lower bound. MAX_NODES caps
// pathological inputs.
export function avoidEarlyRematches(
	order: readonly string[],
	groupOf: (slotId: string) => number,
	met: (a: string, b: string) => boolean,
): string[] {
	const n = order.length;
	const size = largestPowerOfTwoAtLeast(n);
	if (size < 8) return [...order];
	const r1 = standardBracketPairs(size);
	const perQuarter = r1.length / 4;
	const quarterOfSeed: number[] = []; // 0-based seed → quarter
	r1.forEach(([a, b], j) => {
		quarterOfSeed[a - 1] = Math.floor(j / perQuarter);
		quarterOfSeed[b - 1] = Math.floor(j / perQuarter);
	});

	const metPairs: Array<[number, number]> = [];
	for (let i = 0; i < n; i++) {
		for (let j = i + 1; j < n; j++) {
			if (met(order[i], order[j])) metPairs.push([i, j]);
		}
	}
	const group = order.map(groupOf);
	const seedOf = order.map((_, i) => i); // player → 0-based seed
	const playerAt = order.map((_, i) => i); // 0-based seed → player
	const locked: boolean[] = new Array(n).fill(false);

	const swapAt = (seed: number) => {
		const p = playerAt[seed];
		const q = playerAt[seed + 1];
		playerAt[seed] = q;
		playerAt[seed + 1] = p;
		seedOf[p] = seed + 1;
		seedOf[q] = seed;
	};
	const canSwap = (seed: number) =>
		seed >= 0 &&
		seed + 1 < n &&
		!locked[seed] &&
		!locked[seed + 1] &&
		group[playerAt[seed]] === group[playerAt[seed + 1]];
	const sameQuarter = ([p, q]: [number, number]) =>
		quarterOfSeed[seedOf[p]] === quarterOfSeed[seedOf[q]];

	let best: { rematches: number; swaps: number; playerAt: number[] } = {
		rematches: Infinity,
		swaps: Infinity,
		playerAt: [...playerAt],
	};
	const worse = (rematches: number, swaps: number) =>
		rematches > best.rematches ||
		(rematches === best.rematches && swaps >= best.swaps);
	const MAX_NODES = 200_000;
	let nodes = 0;

	const search = (accepted: ReadonlySet<number>, swaps: number) => {
		if (++nodes > MAX_NODES || worse(accepted.size, swaps)) return;
		const open = metPairs.findIndex(
			(pair, k) => !accepted.has(k) && sameQuarter(pair),
		);
		if (open === -1) {
			const rematches = metPairs.filter(sameQuarter).length;
			if (!worse(rematches, swaps)) {
				best = { rematches, swaps, playerAt: [...playerAt] };
			}
			return;
		}
		const [p, q] = metPairs[open];
		const seeds = [
			...new Set([seedOf[p] - 1, seedOf[p], seedOf[q] - 1, seedOf[q]]),
		]
			.filter(canSwap)
			.sort((a, b) => b - a);
		for (const seed of seeds) {
			swapAt(seed);
			locked[seed] = locked[seed + 1] = true;
			search(accepted, swaps + 1);
			locked[seed] = locked[seed + 1] = false;
			swapAt(seed);
		}
		search(new Set([...accepted, open]), swaps);
	};
	search(new Set(), 0);
	return best.playerAt.map((p) => order[p]);
}

export function buildChampionshipRound1(
	qualifierCount: number,
): ChampionshipRound1 {
	if (qualifierCount < 2) {
		throw new Error(
			`Championship requires at least 2 qualifiers; got ${qualifierCount}`,
		);
	}
	const bracket_size = largestPowerOfTwoAtLeast(qualifierCount);
	const pairs = standardBracketPairs(bracket_size);
	const matches: ChampionshipMatchTemplate[] = pairs.map(([a, b], i) => ({
		match_index: i + 1,
		seed_a: a,
		seed_b: b,
		// seed_b > qualifierCount means seed_b is a phantom → bye for seed_a.
		// (In standardBracketPairs the larger seed is always the second of each
		// pair, so checking seed_b is sufficient.)
		is_bye: b > qualifierCount,
	}));
	const bye_count = matches.filter((m) => m.is_bye).length;
	return { bracket_size, bye_count, matches };
}

// The number of matches championship round `roundNumber` holds once every one
// of them exists. Round 1 holds every seat, byes included, and each round
// after it holds half the one before.
export function championshipRoundMatchCount(
	round1MatchCount: number,
	roundNumber: number,
): number {
	return round1MatchCount >> (roundNumber - 1);
}

// The championship as it stands, for the readers that need its shape: the
// round rows in round order, each match with its round number, and round 1's
// match count, which fixes the size of every round after it.
export function championshipShape<
	R extends { round_id: string; phase: Phase; round_number: number },
	M extends { round_id: string },
>(
	rounds: readonly R[],
	matches: readonly M[],
): {
	rounds: R[];
	matches: (M & { round_number: number })[];
	round1MatchCount: number;
} {
	const champRounds = rounds
		.filter((r) => r.phase === "championship")
		.sort((a, b) => a.round_number - b.round_number);
	const roundNumberById = new Map(
		champRounds.map((r) => [r.round_id, r.round_number]),
	);
	const champMatches = matches.flatMap((m) => {
		const roundNumber = roundNumberById.get(m.round_id);
		return roundNumber === undefined
			? []
			: [{ ...m, round_number: roundNumber }];
	});
	return {
		rounds: champRounds,
		matches: champMatches,
		round1MatchCount: champMatches.filter((m) => m.round_number === 1).length,
	};
}

// A match's place in the championship: its round and its 1-based index in
// that round.
export interface BracketPosition {
	round_number: number;
	match_index: number;
}

// The match a championship match feeds: the winner of match i of round N
// plays in match ceil(i / 2) of round N + 1. The seat they take there depends
// on their opponent's seed (readyChampionshipMatches). The Final feeds
// nothing; the caller knows which round that is.
export function fedChampionshipMatch(from: BracketPosition): BracketPosition {
	return {
		round_number: from.round_number + 1,
		match_index: Math.ceil(from.match_index / 2),
	};
}

export interface ChampionshipMatchState extends BracketPosition {
	match_id: string;
	winner_slot_id: string | null;
}

export interface ReadyChampionshipMatch extends BracketPosition {
	// The better seed of the two (the lower championship_seed) is in seat A.
	slot_a_id: string;
	slot_b_id: string;
	// The feeder each seat's winner came from: feeder_a_match_id is the match
	// slot_a_id won. A writer re-checks that they still hold those winners
	// when it inserts the match.
	feeder_a_match_id: string;
	feeder_b_match_id: string;
}

// Every championship match that can be created now: a missing match whose two
// feeders both have a winner. A bye has one, so it counts as decided. The
// answer is the whole bracket rather than the pair a report just decided,
// because some pairs are never named by a report: two adjacent byes are
// decided at the transition, a pair can be decided again after a feeder was
// set back to pending, and a pair decided before this rule shipped reports
// nothing more. A match listed here is created pending, so it cannot make a
// pair of the round after it ready in the same pass.
//
// `slots` supplies each winner's championship_seed, which orders the seats.
// Every championship slot is written with its seed (the transition, and the
// local fixture seeder), so a winner without one is an error.
export function readyChampionshipMatches(
	matches: readonly ChampionshipMatchState[],
	round1MatchCount: number,
	slots: readonly { slot_id: string; championship_seed: number | null }[],
): ReadyChampionshipMatch[] {
	const seeds = new Map<string, number>();
	for (const s of slots) {
		if (s.championship_seed != null) seeds.set(s.slot_id, s.championship_seed);
	}
	const seedOf = (slotId: string): number => {
		const seed = seeds.get(slotId);
		if (seed === undefined) {
			throw new Error(`Championship slot ${slotId} has no championship_seed`);
		}
		return seed;
	};
	const byPosition = new Map<string, ChampionshipMatchState>();
	const key = (roundNumber: number, matchIndex: number) =>
		`${roundNumber}:${matchIndex}`;
	for (const m of matches) {
		byPosition.set(key(m.round_number, m.match_index), m);
	}
	const ready: ReadyChampionshipMatch[] = [];
	for (
		let roundNumber = 1;
		championshipRoundMatchCount(round1MatchCount, roundNumber) >= 2;
		roundNumber++
	) {
		const next = championshipRoundMatchCount(round1MatchCount, roundNumber + 1);
		for (let k = 1; k <= next; k++) {
			if (byPosition.has(key(roundNumber + 1, k))) continue;
			const a = byPosition.get(key(roundNumber, 2 * k - 1));
			const b = byPosition.get(key(roundNumber, 2 * k));
			if (a?.winner_slot_id == null || b?.winner_slot_id == null) continue;
			const [first, second] = [
				{ slot_id: a.winner_slot_id, feeder_match_id: a.match_id },
				{ slot_id: b.winner_slot_id, feeder_match_id: b.match_id },
			].sort((x, y) => seedOf(x.slot_id) - seedOf(y.slot_id));
			ready.push({
				round_number: roundNumber + 1,
				match_index: k,
				slot_a_id: first.slot_id,
				slot_b_id: second.slot_id,
				feeder_a_match_id: first.feeder_match_id,
				feeder_b_match_id: second.feeder_match_id,
			});
		}
	}
	return ready;
}
