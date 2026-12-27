// The momentum curve of a two-human game, with the two seats it is between.
// GameMomentum draws it, and the Momentum entry in overview-blocks.ts asks it
// whether there is one to draw. Apart from momentum.ts because that module is
// mirrored into the Worker, which has no DetailPlayer.
import type { PlayerHistory } from "$lib/types/PlayerHistory";
import type { YieldHistory } from "$lib/types/YieldHistory";
import type { DetailPlayer } from "./helpers";
import { momentumCurve, twoHumanSeats, type MomentumCurve } from "./momentum";

export const MOMENTUM_TITLE = "Momentum";

export interface DuelMomentum {
	/** The seat the curve is drawn for: the lead seat when it is one of the two. */
	a: DetailPlayer;
	b: DetailPlayer;
	curve: MomentumCurve;
}

export function duelMomentum(input: {
	players: DetailPlayer[];
	leadPlayerId: number | null;
	totalTurns: number;
	yieldHistory: YieldHistory[];
	playerHistory: PlayerHistory[];
}): DuelMomentum | null {
	const humans = twoHumanSeats(input.players);
	if (!humans) return null;
	const [a, b] =
		humans[1].playerId === input.leadPlayerId ? [humans[1], humans[0]] : humans;
	if (a.player_id == null || b.player_id == null) return null;
	const curve = momentumCurve({
		a: a.player_id,
		b: b.player_id,
		finalTurn: input.totalTurns,
		yieldHistory: input.yieldHistory,
		playerHistory: input.playerHistory,
	});
	return curve ? { a, b, curve } : null;
}
