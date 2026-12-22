// How far each championship slot has got in the bracket, and the ranking that
// follows from it. Like championship-layout.ts it has no `$lib` imports, so
// cloud's unit project can test it
// (cloud/src/tournament/championship-progress.test.ts).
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

// The slots in championship order: those still in before those knocked out,
// then the furthest round reached, then the better seed. A win counts as
// reaching the next round, so after the final the champion is first and the
// runner-up second.
export function rankChampionship<
	S extends { slot_id: string; championship_seed: number | null },
>(bracket: {
	slots: readonly S[];
	rounds: readonly ProgressRound[];
}): (S & { rank: number; wins: number; losses: number })[] {
	const progress = championshipProgress(bracket.rounds);
	return bracket.slots
		.map((slot) => {
			const p = progress.get(slot.slot_id);
			return {
				slot,
				wins: p?.wins ?? 0,
				losses: p?.losses ?? 0,
				out: p?.outcome === "lost",
				reached: p ? p.lastRound + (p.outcome === "won" ? 1 : 0) : 1,
				seed: slot.championship_seed ?? Number.MAX_SAFE_INTEGER,
			};
		})
		.sort(
			(x, y) =>
				Number(x.out) - Number(y.out) ||
				y.reached - x.reached ||
				x.seed - y.seed,
		)
		.map(({ slot, wins, losses }, i) => ({
			...slot,
			rank: i + 1,
			wins,
			losses,
		}));
}
