// The cell layout of the championship bracket: which cell of which round holds
// a real match and which is still waiting for one. It has no `$lib` imports,
// so cloud's unit project can test it
// (cloud/src/tournament/championship-layout.test.ts). championshipRounds
// (championship-rounds.ts) turns the cells into what the bracket draws.

// A match as the layout reads it. match_index is its 1-based position in its
// round.
export interface LayoutMatch {
	match_index?: number | null;
	winner_slot_id: string | null;
}

// One cell of a round: the real match at that position, or the players its
// feeders have decided so far, one side per feeder.
export type LayoutCell<M> =
	| { match: M }
	| { match: null; slot_a_id: string | null; slot_b_id: string | null };

export interface LayoutRound<M> {
	round_id: string | null; // null when the round has no row yet
	round_number: number;
	cells: LayoutCell<M>[];
}

// The championship's full round structure: every round at the size it will
// have, each cell either the real match at that position or an empty cell.
// Round 1 is created whole at the transition. Every later match is created
// only once both of the matches feeding it are decided (issue #488), so a
// later round can hold some of its matches, or none at all (a reverted result
// deletes the match it fed, and its round row stays). A real match takes the
// cell its match_index names; every other cell is empty.
//
// Bracket depth is fixed by round 1's match count: R1 holds bracket_size/2
// matches and the field halves each round down to a single final, so
// totalRounds = log2(r1Count) + 1. bracket_size is always a power of two,
// so r1Count is too and the log is exact.
//
// An empty cell pre-fills a side only when its feeder (cell 2k or 2k+1 of the
// round before) has a winner (a completed match or a bye); otherwise the side
// stays null. An empty cell with one decided feeder is waiting on the other
// feeder. An empty cell can also have both feeders decided. That state lasts
// until advanceChampionship creates the match. It lasts longer if that call
// fails. An empty cell never carries a winner of its own, so prefill only ever
// propagates outward from real, decided matches.
//
// The sides follow the feeders: cell 2k's winner on side A, cell 2k+1's on
// side B. The match itself lists the better championship seed first
// (readyChampionshipMatches, cloud/src/tournament/bracket.ts). This function
// reads no seeds, so an empty cell with a decided feeder keeps feeder order. A
// player shown on one side of an empty cell can move to the other side when
// the match is created.
export function championshipCells<M extends LayoutMatch>(
	rounds: readonly {
		round_id: string;
		round_number: number;
		matches: readonly M[];
	}[],
): LayoutRound<M>[] {
	const realByNumber = new Map(rounds.map((r) => [r.round_number, r]));
	const round1 = realByNumber.get(1);
	if (!round1) return [];
	const r1Count = round1.matches.length;
	const totalRounds = Math.round(Math.log2(r1Count)) + 1;
	const winnerOf = (cell: LayoutCell<M> | undefined): string | null =>
		cell?.match?.winner_slot_id ?? null;

	const layout: LayoutRound<M>[] = [];
	for (let roundNumber = 1; roundNumber <= totalRounds; roundNumber++) {
		const real = realByNumber.get(roundNumber);
		const byIndex = new Map(
			(real?.matches ?? []).map((m) => [m.match_index, m]),
		);
		const prior = layout.at(-1);
		const size = prior ? prior.cells.length / 2 : r1Count;
		const cells: LayoutCell<M>[] = [];
		for (let k = 0; k < size; k++) {
			const match = byIndex.get(k + 1);
			cells.push(
				match
					? { match }
					: {
							match: null,
							slot_a_id: winnerOf(prior?.cells[2 * k]),
							slot_b_id: winnerOf(prior?.cells[2 * k + 1]),
						},
			);
		}
		layout.push({
			round_id: real?.round_id ?? null,
			round_number: roundNumber,
			cells,
		});
	}
	return layout;
}
