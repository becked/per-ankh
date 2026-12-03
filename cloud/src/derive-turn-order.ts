// Who moves when, derived from the blob at index time: the game's turn style
// (a `games` column) and each seat's place in the turn order (two
// `player_summaries` columns). Migration 0061 adds all three.
//
// `cloud/src/games.ts` writes them on upload and on admin reindex, through
// buildGameRow / handleAdminReindex for the game's style and
// buildSummaryStatements (via derive-player-summary.ts) for the seat pair, so
// both paths share one rule. The seat pair comes from `turnPositions` in
// src/lib/turn-order.ts, which cites the game's rules and which the game page
// reads too. The style is read here because it reads the Worker's blob type.

import type { FullGameData } from "./schemas/game";

// `@TurnStyle`, verbatim. Null when the blob has no setup bag (below
// PARSER_VERSION 2.28.0) or the bag carries no style.
export function blobTurnStyle(blob: FullGameData): string | null {
	return blob.match_metadata.setup_parameters?.TurnStyle ?? null;
}
