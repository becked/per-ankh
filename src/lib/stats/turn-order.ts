// The three places in the turn order, and the name each reads under — one
// vocabulary for the stats Turn order tab and Explore's `turn_order`
// grouping, the way the composition labels serve both the /stats slice
// selector and Explore's Game mode filter.
//
// Relative imports only: the Worker reads this through
// $lib/query/vocabulary-rosters (cloud/src/query/ask.ts) and has no `$lib`
// alias.

import type { TurnOrderPosition } from "./types";

// Reading order, which is turn order: first, the seats between, last.
export const TURN_ORDER_POSITIONS: readonly TurnOrderPosition[] = [
	"first",
	"between",
	"last",
];

// "Had the first turn" is how players say it. The Turn order chart renames
// `last` in a duel (charts/turn-order.ts); Explore mixes game modes, so it
// keeps these.
const POSITION_LABELS: Readonly<Record<TurnOrderPosition, string>> = {
	first: "First turn",
	between: "Middle turns",
	last: "Last turn",
};

// Looked up rather than asserted, because an Explore value arrives off the
// wire as a bare string; a value naming no position labels itself.
export function turnOrderPositionLabel(value: string): string {
	return POSITION_LABELS[value as TurnOrderPosition] ?? value;
}
