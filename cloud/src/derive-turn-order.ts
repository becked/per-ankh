// Who moves when, derived from the blob at index time: the game's turn style
// and simultaneous opening (two `games` columns) and each seat's place in the
// turn order (two `player_summaries` columns). Migration 0061 adds all four.
//
// `cloud/src/games.ts` writes them on upload and on admin reindex, through
// buildGameRow / handleAdminReindex for the game pair and
// buildSummaryStatements (via derive-player-summary.ts) for the seat pair, so
// both paths share one rule.
//
// How the game orders turns, from `Reference/Source`:
//
//   * Turns are sequential except while they are simultaneous, and they are
//     simultaneous only in a network game. `Game.isSimultaneous` is false
//     unless `Game.isNetwork()` holds (NETWORK, LAN or SERVER —
//     `InfoHelpers.isNetworkGameMode`); then it is true while
//     `getTurn() <= getSimultaneousTurns()`, and on every turn under a style
//     with `bSimultaneous` (TURNSTYLE_SIMULTANEOUS). During those turns
//     `Game.isTeamTurn` is true for every team, so nobody moves first.
//   * A game moves seat by seat, upward from seat 0 among the playing seats
//     (`Game.getNextPlayerInTurn`), AI seats included, when
//     `Game.isSplitTeamTurnStyle` holds: the style has `bTeamSplit`
//     (TURNSTYLE_STRICT), or the game is not a team game. Otherwise it moves
//     team by team in team order, every seat of a team at once
//     (`Game.getNextTeamAlive`). `Game.nextTeamTurn` chooses between the two.
//   * `Game.isTeamGame` is `getNumTeamsInt() != getNumPlayersInt()`: fewer
//     teams than seats.
//   * A dead seat leaves the order in a network game and keeps its turn in
//     Play-by-Cloud and hotseat (`Player.isPlaying`). A save records final
//     state, so the position stored here is the turn-1 order.

import type { FullGameData } from "./schemas/game";

// The style whose split (`bTeamSplit` in turnStyle.xml) makes a team game
// move seat by seat, and the one whose `bSimultaneous` gives no seat a turn
// of its own.
const SPLIT_TEAM_STYLE = "TURNSTYLE_STRICT";
const SIMULTANEOUS_STYLE = "TURNSTYLE_SIMULTANEOUS";

// The modes `InfoHelpers.isNetworkGameMode` accepts, the only ones in which
// `Game.isSimultaneous` can be true.
const NETWORK_GAME_MODES: ReadonlySet<string> = new Set([
	"NETWORK",
	"LAN",
	"SERVER",
]);

export interface TurnSettings {
	// `@TurnStyle`, verbatim. Null when the blob has no setup bag (below
	// PARSER_VERSION 2.28.0) or the bag carries no style.
	turnStyle: string | null;
	// `@SimultaneousTurns`, the length of the simultaneous opening. The parser
	// writes the attribute only when it is above zero, so a bag without the
	// key means 0. Null means unknown: no bag at all.
	simultaneousTurns: number | null;
}

export function turnSettings(
	setup: Readonly<Record<string, string>> | null | undefined,
): TurnSettings {
	if (setup == null) return { turnStyle: null, simultaneousTurns: null };
	const raw = setup.SimultaneousTurns;
	const turns = raw === undefined ? 0 : Number(raw);
	return {
		turnStyle: setup.TurnStyle ?? null,
		simultaneousTurns: Number.isInteger(turns) ? turns : null,
	};
}

export function blobTurnSettings(blob: FullGameData): TurnSettings {
	return turnSettings(blob.match_metadata.setup_parameters);
}

export interface TurnPosition {
	// 1-based place in the turn order.
	position: number;
	// How many places the game has: its seats, or its teams where the
	// position is a team's rank.
	count: number;
}

// The roster fields a turn position reads.
export interface TurnOrderSeat {
	player_index: number;
	// Absent on a blob parsed before PARSER_VERSION 2.31.0.
	team_id?: number | null;
}

/**
 * Each seat's place in the turn order, by player index. A seat absent from
 * the map has no position:
 *
 *   * every seat under TURNSTYLE_SIMULTANEOUS, where nobody moves first;
 *   * every seat of a game with more than two seats and no team data, which
 *     cannot say whether it was a team game;
 *   * every seat of a team game with no recorded style, which cannot say
 *     whether it moved by team or by seat.
 */
export function turnPositions(
	roster: readonly TurnOrderSeat[],
	turnStyle: string | null,
): Map<number, TurnPosition> {
	const out = new Map<number, TurnPosition>();
	if (turnStyle === SIMULTANEOUS_STYLE) return out;

	const teamsKnown = roster.every((p) => p.team_id != null);
	if (!teamsKnown && roster.length > 2) return out;

	const teams = teamsKnown
		? [...new Set(roster.map((p) => p.team_id as number))].sort((a, b) => a - b)
		: [];
	const teamGame = teamsKnown && teams.length < roster.length;

	if (teamGame && turnStyle === null) return out;

	if (teamGame && turnStyle !== SPLIT_TEAM_STYLE) {
		for (const p of roster) {
			out.set(p.player_index, {
				position: teams.indexOf(p.team_id as number) + 1,
				count: teams.length,
			});
		}
		return out;
	}

	const seats = roster.map((p) => p.player_index).sort((a, b) => a - b);
	for (const p of roster) {
		out.set(p.player_index, {
			position: seats.indexOf(p.player_index) + 1,
			count: seats.length,
		});
	}
	return out;
}

/**
 * Whether the game opened on simultaneous turns, or null when the blob cannot
 * say. A `SimultaneousTurns` value outside a network game opens nothing,
 * because `Game.isSimultaneous` returns false before reading it.
 */
export function simultaneousOpening(
	simultaneousTurns: number | null,
	gameMode: string | null,
): boolean | null {
	if (simultaneousTurns === null) return null;
	if (simultaneousTurns === 0) return false;
	if (gameMode === null) return null;
	return NETWORK_GAME_MODES.has(gameMode);
}

/**
 * A seat's turn position as the three values the stats chart and Explore
 * group by — first, in between, last — over the `player_summaries` alias
 * given. NULL where the seat has no position.
 *
 * Shared by the stats bundle's base read and the Explore `turn_order`
 * dimension, so the two cannot disagree about which seat moved last. A game
 * with one place reads as `first`, which is checked before `last`.
 */
export function turnOrderPositionSql(alias: string): string {
	return `CASE WHEN ${alias}.turn_position IS NULL THEN NULL WHEN ${alias}.turn_position = 1 THEN 'first' WHEN ${alias}.turn_position = ${alias}.turn_position_count THEN 'last' ELSE 'between' END`;
}
