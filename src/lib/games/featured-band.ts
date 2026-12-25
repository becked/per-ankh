// What FeaturedGameBand shows, from each payload a surface has.
import type { PublicRecentGame, TournamentLatestGame } from "$lib/api-cloud";
import { cardPlayerOrder } from "$lib/card-player-order";
import { mapScriptLabel } from "$lib/map-settings";
import { matchBracketLabel } from "$lib/tournament/bracket-label";
import {
	matchSlotAvatarUrl,
	matchSlotDisplayName,
	matchSlotNation,
	matchSlotOutcome,
} from "$lib/tournament/match-occupant";
import {
	formatEnum,
	savedGameName,
	seatLabel,
	turnCount,
} from "$lib/utils/formatting";

export interface BandSide {
	key: string;
	name: string;
	nation: string | null;
	won: boolean;
	// Omitted for a side drawn with no avatar. Null draws the unclaimed one.
	avatarUrl?: string | null;
}

export interface BandContent {
	// The two players, the winner first. Empty when the band shows the game's
	// title instead.
	sides: BandSide[];
	details: string[];
}

const winnerFirst = (sides: BandSide[]): BandSide[] =>
	sides.toSorted((a, b) => Number(b.won) - Number(a.won));

const present = (details: (string | null | undefined)[]): string[] =>
	details.filter((d): d is string => Boolean(d));

// A tournament match, with its occupants for the players.
export function matchBand({
	tournament,
	match,
	game,
}: TournamentLatestGame): BandContent {
	return {
		sides: winnerFirst(
			(["a", "b"] as const).map((side) => ({
				key: side,
				name: matchSlotDisplayName(match, side, {}) ?? "Unknown",
				avatarUrl: matchSlotAvatarUrl(match, side, {}),
				nation: matchSlotNation(match, side),
				won: matchSlotOutcome(match, side) === "won",
			})),
		),
		details: present([
			present([
				matchBracketLabel(tournament, match),
				match.round_number != null ? `Round ${match.round_number}` : null,
			]).join(" · "),
			mapScriptLabel(match.map_script ?? game.map_class),
			turnCount(game.total_turns),
		]),
	};
}

// A game on its own, with its seats for the players. Only the uploader's seat
// has an account behind it, so only that one has an avatar.
export function gameBand(game: PublicRecentGame): BandContent {
	const duel = game.players.length === 2;
	// An unnamed game's title already gives its turns (formatStoredGameTitle).
	const turnsInTitle = !duel && savedGameName(game) === null;
	return {
		sides: duel
			? winnerFirst(
					cardPlayerOrder(game.players).map((p) => ({
						key: String(p.player_index),
						name: seatLabel(p),
						nation: p.nation,
						won: p.is_winner,
						...(p.is_uploader ? { avatarUrl: game.uploader_avatar_url } : {}),
					})),
				)
			: [],
		details: present([
			game.victory_type ? formatEnum(game.victory_type, "VICTORY_") : null,
			mapScriptLabel(game.map_class),
			turnsInTitle ? null : turnCount(game.total_turns),
		]),
	};
}
