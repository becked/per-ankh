// How the corpus's focal seats fared by where they sat in the turn order
// (issue #390), cut by composition, turn style and simultaneous opening.
//
// The position is stored per seat at upload and reindex
// (cloud/src/derive-turn-order.ts cites the game rules), so this is a tally:
// one pass over the focal rows the rest of the bundle reads.
//
// Three positions rather than 1…N. Position k exists only in games with at
// least k sides, and a bigger game has a lower win rate at every position, so
// a row per position would skew the later ones by game size. Every game has a
// first and a last mover, so those two rows compare across seat counts, and
// every seat between them is the third.

import { simultaneousOpening } from "../derive-turn-order";
import type { GameComposition } from "../games-scope";
import type { TurnOrderCell, TurnOrderPosition } from "./types";

export interface TurnOrderSeatRow {
	game_id: string;
	is_winner: number;
	// turnOrderPositionSql (games-scope.ts) over the seat.
	turn_order: TurnOrderPosition | null;
	// The game's victory type. Set on every game with a winner: the upload
	// schema requires `victory_type` on the blob's winner (WinnerInfo,
	// cloud/src/schemas/game.ts), and the column is written from it.
	victory_type: string | null;
	turn_style: string | null;
	simultaneous_turns: number | null;
	game_mode: string | null;
}

// `compositions` maps a game to its roster composition
// (COMPOSITION_GAME_IDS_SQL, games-scope.ts). A game it lacks is in no cell.
export function buildTurnOrder(
	rows: readonly TurnOrderSeatRow[],
	decided: ReadonlySet<string>,
	compositions: ReadonlyMap<string, GameComposition>,
): TurnOrderCell[] {
	const cells = new Map<string, TurnOrderCell>();
	for (const r of rows) {
		if (!decided.has(r.game_id)) continue;
		const composition = compositions.get(r.game_id);
		if (composition === undefined || r.turn_order === null) continue;
		const opening = simultaneousOpening(r.simultaneous_turns, r.game_mode);
		const key = [composition, r.turn_style, opening, r.turn_order].join("|");
		let cell = cells.get(key);
		if (!cell) {
			cell = {
				composition,
				turn_style: r.turn_style,
				simultaneous_opening: opening,
				position: r.turn_order,
				games: 0,
				wins: 0,
				victories: {},
			};
			cells.set(key, cell);
		}
		cell.games += 1;
		if (r.is_winner === 1) {
			cell.wins += 1;
			// A winning seat's game has a winner, so its victory type is set
			// (see the row type).
			const victory = r.victory_type as string;
			cell.victories[victory] = (cell.victories[victory] ?? 0) + 1;
		}
	}
	return [...cells.values()];
}
