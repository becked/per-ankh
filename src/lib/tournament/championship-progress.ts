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
