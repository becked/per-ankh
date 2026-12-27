// The sparkline for one game off the public feed, for every surface that draws
// a PublicRecentGame: momentum for a duel the model has scored, otherwise
// victory points. `git grep -n 'game-sparkline'` finds the surfaces.

import type { PublicRecentGame } from "$lib/api-cloud";
import { cardPlayerOrder } from "$lib/card-player-order";
import type { ChartOption } from "$lib/echarts";
import {
	momentumSides,
	momentumSparklineOption,
} from "$lib/momentum-sparkline";
import { vpSparklineOption } from "$lib/vp-sparkline";

// Null when the game has neither series.
export function gameSparklineOption(
	game: PublicRecentGame,
): ChartOption | null {
	const momentum = momentumSides(game.players);
	if (momentum) return momentumSparklineOption(momentum);

	const players = cardPlayerOrder(game.players);
	if (!players.some((p) => p.vp_series.length > 0)) return null;
	return vpSparklineOption(
		players.map((p) => ({
			playerName: p.player_name,
			nation: p.nation,
			points: p.vp_series.map((pt): [number, number] => [pt.turn, pt.vp]),
			// `final_points` is this seat's end-state total, written at upload
			// (derive-player-summary.ts). The feed has no blob to recompute from,
			// so a game uploaded before that recomputation shipped keeps the
			// recorded sample here until an operator reparse.
			endStateTotal: p.final_points,
		})),
		game.total_turns,
	);
}
