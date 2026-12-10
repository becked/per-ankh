// A Swiss division's matches laid out by round and by the record each match
// was paired at, with the players who have advanced or been eliminated: the
// division's Rounds grid (SwissFlowBracket) and the phone's round-by-round
// view (SwissRoundList) both read it.
import type { SlotStanding, TournamentMatch } from "$lib/api-cloud";
import { matchSlotOutcome } from "$lib/tournament/match-occupant";

// Each slot's current occupant, by slot id. The match cards fall back to the
// labels and avatars for a pending match. The advancing and eliminated lists
// name the occupant too, and link to their profile through the ids and slugs:
// so they resolve the way the labels do, rather than from a match snapshot.
// The slug links straight to /u/<slug> rather than through the id URL's
// redirect; both are null for an unclaimed slot, and the slug for an occupant
// without one.
export function swissSlotLookups(standings: SlotStanding[]): {
	labels: Record<string, string>;
	avatars: Record<string, string | null>;
	userIds: Record<string, string | null>;
	slugs: Record<string, string | null>;
} {
	const labels: Record<string, string> = {};
	const avatars: Record<string, string | null> = {};
	const userIds: Record<string, string | null> = {};
	const slugs: Record<string, string | null> = {};
	for (const s of standings) {
		labels[s.slot_id] = s.display_name ?? `slot ${s.slot_id.slice(0, 6)}`;
		avatars[s.slot_id] = s.avatar_url;
		userIds[s.slot_id] = s.user_id;
		slugs[s.slot_id] = s.slug;
	}
	return { labels, avatars, userIds, slugs };
}

export type Bucket = {
	round: number;
	wins: number; // entering this round
	losses: number;
	matches: TournamentMatch[];
};
export type StatusChip = {
	slot_id: string;
	crossedAtRound: number;
	finalWins: number;
	finalLosses: number;
};
type SlotRecord = { wins: number; losses: number };

// Bucket rank order, mirroring compareForPairing in
// cloud/src/tournament/pairing.ts: more wins first, then fewer losses.
// "Worse" = the record the engine buckets lower, i.e. the one a floater
// drops into.
function isWorseRecord(a: SlotRecord, b: SlotRecord): boolean {
	if (a.wins !== b.wins) return a.wins < b.wins;
	return a.losses > b.losses;
}

// Walk matches in round order, tracking each slot's running record so we
// can bucket each match by the (W, L) the players carried INTO that
// round. Per-Ankh's Swiss pairs by exactly this bucket (see
// cloud/src/tournament/pairing.ts), so the two slots normally share an
// entering record — but not always: an odd bucket floats its lowest-ranked
// slot DOWN into the next one, which then pairs a better record against a
// worse one. The engine pairs that match inside the lower bucket, so we
// bucket by the worse of the two records to place it where it was paired.
export function swissFlowLayout(
	matches: TournamentMatch[],
	standings: SlotStanding[],
	winsToAdvance: number,
	lossesToEliminate: number,
): {
	buckets: Bucket[];
	advanced: StatusChip[];
	eliminated: StatusChip[];
	maxRoundSeen: number;
} {
	const sorted = [...matches].sort(
		(a, b) => (a.round_number ?? 0) - (b.round_number ?? 0),
	);
	const record: Record<string, { wins: number; losses: number }> = {};
	for (const s of standings) {
		record[s.slot_id] = { wins: 0, losses: 0 };
	}

	const buckets: Record<string, Bucket> = {};
	const advanced: StatusChip[] = [];
	const eliminated: StatusChip[] = [];
	const declared: Record<string, true> = {};

	let maxRoundSeen = 0;
	for (const m of sorted) {
		const r = m.round_number ?? 0;
		if (r === 0) continue;
		maxRoundSeen = Math.max(maxRoundSeen, r);
		const aRec = record[m.slot_a_id] ?? { wins: 0, losses: 0 };
		const bRec = m.slot_b_id
			? (record[m.slot_b_id] ?? { wins: 0, losses: 0 })
			: null;
		// Byes have no slot_b, so they sit in the recipient's own bucket.
		const pairRec = bRec !== null && isWorseRecord(bRec, aRec) ? bRec : aRec;
		const key = `${r}|${pairRec.wins}-${pairRec.losses}`;
		let bucket = buckets[key];
		if (!bucket) {
			bucket = {
				round: r,
				wins: pairRec.wins,
				losses: pairRec.losses,
				matches: [],
			};
			buckets[key] = bucket;
		}
		bucket.matches.push(m);

		if (m.status === "complete" || m.status === "forfeit") {
			const aWon = matchSlotOutcome(m, "a") === "won";
			record[m.slot_a_id] = {
				wins: aRec.wins + (aWon ? 1 : 0),
				losses: aRec.losses + (aWon ? 0 : 1),
			};
			if (m.slot_b_id) {
				const bRec = record[m.slot_b_id] ?? { wins: 0, losses: 0 };
				record[m.slot_b_id] = {
					wins: bRec.wins + (aWon ? 0 : 1),
					losses: bRec.losses + (aWon ? 1 : 0),
				};
			}
		} else if (m.status === "bye") {
			record[m.slot_a_id] = {
				wins: aRec.wins + 1,
				losses: aRec.losses,
			};
		}

		// Check threshold crossings after this match. Declaring inside
		// the match loop (not per-round) means a slot that hits the
		// threshold mid-round shows up in the gutter labelled with the
		// round they crossed in.
		for (const slotId of Object.keys(record)) {
			if (declared[slotId]) continue;
			const rec = record[slotId];
			if (rec.wins >= winsToAdvance) {
				advanced.push({
					slot_id: slotId,
					crossedAtRound: r,
					finalWins: rec.wins,
					finalLosses: rec.losses,
				});
				declared[slotId] = true;
			} else if (rec.losses >= lossesToEliminate) {
				eliminated.push({
					slot_id: slotId,
					crossedAtRound: r,
					finalWins: rec.wins,
					finalLosses: rec.losses,
				});
				declared[slotId] = true;
			}
		}
	}

	advanced.sort((a, b) => a.crossedAtRound - b.crossedAtRound);
	eliminated.sort((a, b) => a.crossedAtRound - b.crossedAtRound);

	return {
		buckets: Object.values(buckets),
		advanced,
		eliminated,
		maxRoundSeen,
	};
}
