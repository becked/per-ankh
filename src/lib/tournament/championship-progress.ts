// How far each championship slot has got in the bracket. Like
// championship-layout.ts it has no `$lib` imports, so cloud's unit project can
// test it (cloud/src/tournament/championship-progress.test.ts).
import { matchSlotOutcome } from "./match-occupant";

interface ProgressMatch {
	status: "pending" | "complete" | "forfeit" | "bye";
	slot_a_id: string | null;
	slot_b_id: string | null;
	winner_slot_id: string | null;
}

interface ProgressRound {
	round_number: number;
	matches: readonly ProgressMatch[];
}

export interface SlotProgress {
	// The latest round the slot has a match in, and how that match ended. A bye
	// is a win here: it moves the slot to the next round.
	lastRound: number;
	outcome: "won" | "lost" | "pending";
	// The championship record. Byes don't count: nobody played them.
	wins: number;
	losses: number;
}

export function championshipProgress(
	rounds: readonly ProgressRound[],
): Map<string, SlotProgress> {
	const progress = new Map<string, SlotProgress>();
	for (const r of rounds) {
		for (const m of r.matches) {
			for (const side of ["a", "b"] as const) {
				const slotId = side === "a" ? m.slot_a_id : m.slot_b_id;
				const outcome = matchSlotOutcome(m, side);
				// A bye's empty side has no slot to record.
				if (!slotId || outcome === null) continue;
				const cur = progress.get(slotId);
				const latest =
					cur && cur.lastRound >= r.round_number
						? { lastRound: cur.lastRound, outcome: cur.outcome }
						: { lastRound: r.round_number, outcome };
				const played = m.status !== "bye";
				progress.set(slotId, {
					...latest,
					wins: (cur?.wins ?? 0) + (played && outcome === "won" ? 1 : 0),
					losses: (cur?.losses ?? 0) + (played && outcome === "lost" ? 1 : 0),
				});
			}
		}
	}
	return progress;
}

export interface ChampionshipStanding<S> {
	slot: S;
	// The round the slot is in: the one it is playing, the next one once it has
	// won (even before that round is generated), or the one it went out in.
	round: number;
	eliminated: boolean;
	isChampion: boolean;
}

// Every slot's place in the bracket, in seed order.
export function championshipStandings<
	S extends { slot_id: string; championship_seed: number | null },
>(
	slots: readonly S[],
	rounds: readonly ProgressRound[],
	// The champion is only awarded once the tournament is complete.
	isComplete: boolean,
): ChampionshipStanding<S>[] {
	// Rounds the full bracket spans (5–8 players → 3), so a win in the last one
	// reads as the championship rather than an advance.
	const totalRounds =
		slots.length >= 2 ? Math.ceil(Math.log2(slots.length)) : 1;
	const progress = championshipProgress(rounds);
	return slots
		.slice()
		.sort(
			(a, b) =>
				(a.championship_seed ?? Infinity) - (b.championship_seed ?? Infinity),
		)
		.map((slot) => {
			const p = progress.get(slot.slot_id);
			const isChampion =
				isComplete && p?.outcome === "won" && p.lastRound >= totalRounds;
			const advanced = p?.outcome === "won" && !isChampion;
			return {
				slot,
				round: (p?.lastRound ?? 1) + (advanced ? 1 : 0),
				eliminated: p?.outcome === "lost",
				isChampion,
			};
		});
}

// The slots still in, grouped by the round they are in, furthest round first.
// Each group keeps the order the rows came in.
export function stillInByRound<S>(
	standings: readonly ChampionshipStanding<S>[],
): { round: number; standings: ChampionshipStanding<S>[] }[] {
	const groups = new Map<number, ChampionshipStanding<S>[]>();
	for (const s of standings) {
		if (s.eliminated) continue;
		const group = groups.get(s.round);
		if (group) group.push(s);
		else groups.set(s.round, [s]);
	}
	return [...groups]
		.sort(([a], [b]) => b - a)
		.map(([round, group]) => ({ round, standings: group }));
}
