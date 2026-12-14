import type { BracketResponse, TournamentMatch } from "$lib/api-cloud";
import { championshipRounds } from "$lib/tournament/championship-rounds";

// The championship's synthesized cells as TournamentMatch rows, for the
// page-level match-popover lookup and the Next Match panel. A championship
// match after round 1 is created server-side only once both of the matches
// feeding it are decided, so a semifinal has no row while one of its
// quarterfinals is unplayed, and the final has none until both semis report.
// The cells are the ones `championshipRounds` draws, so the popover and the
// bracket agree on their ids and on which feeder winners prefill them. An
// undecided feeder leaves its side empty, which renders as "TBD" downstream.
//
// Returns one TournamentMatch per synthetic cell, flat (callers can re-group
// by round_number if needed). Returns an empty list when the bracket has no
// rounds yet, or every match it will have.
export function synthesizeChampionshipPlaceholders(
	bracket: BracketResponse,
): TournamentMatch[] {
	return championshipRounds(bracket).flatMap((round) =>
		round.matches
			.filter((m) => m.is_placeholder)
			.map((m) => ({
				match_id: m.match_id,
				round_number: round.round_number,
				phase: "championship" as const,
				division: null,
				slot_a_id: m.slot_a_id ?? "",
				slot_b_id: m.slot_b_id,
				map_pool_id: null,
				map_script: null,
				pick_order_winner_slot_id: null,
				status: "pending" as const,
				winner_slot_id: null,
				game_id: null,
				reported_by_user_id: null,
				reported_at: null,
				notes: null,
				slot_a_display_name: null,
				slot_a_user_id: null,
				slot_a_slug: null,
				slot_a_avatar_url: null,
				slot_a_nation: null,
				slot_a_archetype: null,
				slot_a_discord_username: null,
				slot_a_discord_id: null,
				slot_b_display_name: null,
				slot_b_user_id: null,
				slot_b_slug: null,
				slot_b_avatar_url: null,
				slot_b_nation: null,
				slot_b_archetype: null,
				slot_b_discord_username: null,
				slot_b_discord_id: null,
				parts: [],
				parts_rev: 0,
				match_number: null,
				is_placeholder: true,
			})),
	);
}
