// The championship's rounds as the bracket draws them, real and synthesized:
// the bracket tree (ChampionshipBracketTree) and the phone's round-by-round
// view (ChampionshipRoundList) both read them.
import type { BracketResponse } from "$lib/api-cloud";
import {
	matchDisplayStatus,
	type MatchDisplayStatus,
} from "$lib/tournament/parts";

// Live (current-occupant) lookup maps, the fall-through for pending matches
// and for synthesized placeholder cells in unreported rounds.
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
// placeholder standing in for a future round.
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

// The championship's full round structure, including rounds the backend
// hasn't generated yet. Future rounds are materialized lazily server-side
// (a round is only created once the prior round completes), so to render
// the complete bracket we synthesize the missing rounds here.
//
// Bracket depth is fixed by round 1's match count: R1 holds bracket_size/2
// matches and the field halves each round down to a single final, so
// totalRounds = log2(r1Count) + 1. bracket_size is always a power of two,
// so r1Count is too and the log is exact.
//
// A synthesized match pre-fills a slot only when its feeder match already
// has a winner (a completed match or a bye); otherwise the slot stays null
// and renders as "TBD". Synthesized matches never carry a winner of their
// own, so prefill only ever propagates outward from real, decided matches.
export function championshipRounds(
	bracket: BracketResponse,
): BracketRoundModel[] {
	const real = [...bracket.rounds].sort(
		(a, b) => a.round_number - b.round_number,
	);
	if (real.length === 0) return [];

	const model: BracketRoundModel[] = real.map((r) => ({
		round_id: r.round_id,
		round_number: r.round_number,
		matches: r.matches.map((m) => ({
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
		})),
	}));

	const r1Count = model[0].matches.length;
	const totalRounds = Math.round(Math.log2(r1Count)) + 1;

	// Append synthesized rounds until the bracket reaches full depth. Round
	// numbers are contiguous from 1, so the next round's number is always
	// the current model length + 1, and its feeder is the prior round.
	for (
		let roundNumber = model.length + 1;
		roundNumber <= totalRounds;
		roundNumber++
	) {
		const prior = model[roundNumber - 2];
		const matches: BracketMatch[] = [];
		for (let k = 0; k < prior.matches.length / 2; k++) {
			const feederA = prior.matches[2 * k];
			const feederB = prior.matches[2 * k + 1];
			matches.push({
				match_id: `placeholder-r${roundNumber}-m${k}`,
				slot_a_id: feederA?.winner_slot_id ?? null,
				slot_b_id: feederB?.winner_slot_id ?? null,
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
			});
		}
		model.push({
			round_id: `placeholder-round-${roundNumber}`,
			round_number: roundNumber,
			matches,
		});
	}

	return model;
}
