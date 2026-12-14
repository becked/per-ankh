// The championship's rounds as the bracket draws them, real and synthesized:
// the bracket tree (ChampionshipBracketTree) and the phone's round-by-round
// view (ChampionshipRoundList) both read them.
import type { BracketResponse, TournamentMatch } from "$lib/api-cloud";
import {
	matchDisplayStatus,
	type MatchDisplayStatus,
} from "$lib/tournament/parts";

// Live (current-occupant) lookup maps, the fall-through for pending matches
// and for synthesized placeholder cells.
export function championshipLiveSlots(bracket: BracketResponse): {
	labels: Record<string, string>;
	avatars: Record<string, string | null>;
} {
	const labels: Record<string, string> = {};
	const avatars: Record<string, string | null> = {};
	for (const s of bracket.slots) {
		labels[s.slot_id] = s.display_name ?? `seed ${s.championship_seed ?? "?"}`;
		avatars[s.slot_id] = s.avatar_url;
	}
	return { labels, avatars };
}

export function roundTitle(roundNumber: number, totalRounds: number): string {
	if (roundNumber === totalRounds) return "Final";
	if (roundNumber === totalRounds - 1) return "Semifinal";
	if (roundNumber === totalRounds - 2) return "Quarterfinal";
	return `Round ${roundNumber}`;
}

// A match in the bracket model: either a real DB match or a synthesized
// placeholder standing in for a match that has no row yet.
export type BracketMatch = {
	match_id: string; // real match_id, or a synthetic key for placeholders
	slot_a_id: string | null;
	slot_b_id: string | null;
	winner_slot_id: string | null;
	map_pool_id: string | null;
	map_script: string | null;
	status: "pending" | "complete" | "forfeit" | "bye";
	// Parts-refined status for the card chip (null on placeholders/byes).
	display_status: MatchDisplayStatus | null;
	is_placeholder: boolean;
	// Server-assigned "Match N" (null on byes and synthesized placeholders).
	match_number: number | null;
	// Snapshot-derived fields propagated from the underlying real match
	// (migration 0024). NULL on synthesized placeholders and on
	// still-pending matches.
	slot_a_display_name: string | null;
	slot_a_user_id: string | null;
	slot_a_avatar_url: string | null;
	slot_a_nation: string | null;
	slot_a_archetype: string | null;
	slot_b_display_name: string | null;
	slot_b_user_id: string | null;
	slot_b_avatar_url: string | null;
	slot_b_nation: string | null;
	slot_b_archetype: string | null;
};

export type BracketRoundModel = {
	round_id: string;
	round_number: number;
	matches: BracketMatch[];
};

// The championship's full round structure: every round at the size it will
// have, each cell either the real match at that position or a synthesized
// placeholder. Round 1 is created whole at the transition. Every later match
// is created only once both of the matches feeding it are decided (issue
// #488), so a later round can hold some of its matches, or none at all (a
// reverted result deletes the match it fed, and its round row stays). A real
// match takes the cell its match_index names; every other cell is a
// placeholder.
//
// Bracket depth is fixed by round 1's match count: R1 holds bracket_size/2
// matches and the field halves each round down to a single final, so
// totalRounds = log2(r1Count) + 1. bracket_size is always a power of two,
// so r1Count is too and the log is exact.
//
// A placeholder pre-fills a side only when its feeder (cell 2k or 2k+1 of the
// round before) has a winner (a completed match or a bye); otherwise the side
// stays null and renders as "TBD". A feeder with a winner and no match after
// it is the moment between a result and its pair's: the other feeder is still
// undecided, so the cell is still a placeholder. Placeholders never carry a
// winner of their own, so prefill only ever propagates outward from real,
// decided matches.
export function championshipRounds(
	bracket: BracketResponse,
): BracketRoundModel[] {
	const realByNumber = new Map(bracket.rounds.map((r) => [r.round_number, r]));
	const round1 = realByNumber.get(1);
	if (!round1) return [];
	const r1Count = round1.matches.length;
	const totalRounds = Math.round(Math.log2(r1Count)) + 1;

	const model: BracketRoundModel[] = [];
	for (let roundNumber = 1; roundNumber <= totalRounds; roundNumber++) {
		const real = realByNumber.get(roundNumber);
		const byIndex = new Map(
			(real?.matches ?? []).map((m) => [m.match_index, m]),
		);
		const prior = model.at(-1);
		const size = prior ? prior.matches.length / 2 : r1Count;
		const matches: BracketMatch[] = [];
		for (let k = 0; k < size; k++) {
			const m = byIndex.get(k + 1);
			matches.push(
				m
					? realMatch(m)
					: placeholderMatch(
							roundNumber,
							k,
							prior?.matches[2 * k]?.winner_slot_id ?? null,
							prior?.matches[2 * k + 1]?.winner_slot_id ?? null,
						),
			);
		}
		model.push({
			round_id: real?.round_id ?? `placeholder-round-${roundNumber}`,
			round_number: roundNumber,
			matches,
		});
	}
	return model;
}

function realMatch(m: TournamentMatch): BracketMatch {
	return {
		match_id: m.match_id,
		slot_a_id: m.slot_a_id,
		slot_b_id: m.slot_b_id,
		winner_slot_id: m.winner_slot_id,
		map_pool_id: m.map_pool_id,
		map_script: m.map_script,
		status: m.status,
		display_status: matchDisplayStatus(m),
		is_placeholder: false,
		match_number: m.match_number,
		slot_a_display_name: m.slot_a_display_name,
		slot_a_user_id: m.slot_a_user_id,
		slot_a_avatar_url: m.slot_a_avatar_url,
		slot_a_nation: m.slot_a_nation,
		slot_a_archetype: m.slot_a_archetype,
		slot_b_display_name: m.slot_b_display_name,
		slot_b_user_id: m.slot_b_user_id,
		slot_b_avatar_url: m.slot_b_avatar_url,
		slot_b_nation: m.slot_b_nation,
		slot_b_archetype: m.slot_b_archetype,
	};
}

// `k` is the cell's 0-based position in its round.
function placeholderMatch(
	roundNumber: number,
	k: number,
	slotAId: string | null,
	slotBId: string | null,
): BracketMatch {
	return {
		match_id: `placeholder-r${roundNumber}-m${k}`,
		slot_a_id: slotAId,
		slot_b_id: slotBId,
		winner_slot_id: null,
		map_pool_id: null,
		map_script: null,
		status: "pending",
		display_status: null,
		is_placeholder: true,
		match_number: null,
		slot_a_display_name: null,
		slot_a_user_id: null,
		slot_a_avatar_url: null,
		slot_a_nation: null,
		slot_a_archetype: null,
		slot_b_display_name: null,
		slot_b_user_id: null,
		slot_b_avatar_url: null,
		slot_b_nation: null,
		slot_b_archetype: null,
	};
}
