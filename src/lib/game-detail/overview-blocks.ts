// What a titled block of an analysis tab is, and the Overview tab's own.
// Apart from tab-blocks.ts, which holds every other tab's, because Overview is
// in the route's bundle and those load on demand.
import type { FullGameData } from "$lib/parser/types";
import { duelMomentum, MOMENTUM_TITLE } from "./duel-momentum";
import {
	blockAnchor,
	type ChartViews,
	type GameTabId,
} from "./game-tabs.svelte";
import type { DetailPlayer } from "./helpers";

export type BlockContext = { game: FullGameData; players: DetailPlayer[] };

export type BlockEntry = {
	title: string | ((ctx: BlockContext) => string);
	shows: (ctx: BlockContext) => boolean;
	/** For a chart behind a switch: the one switch, at the position showing it. */
	view?: Partial<ChartViews>;
	/** Common words for the block that its title lacks, which Find matches too. */
	aliases?: readonly string[];
};

/** One block of a tab, for one game. */
export type TabBlock = {
	title: string;
	/** Worked out when read, since some rules compute a whole series. */
	readonly shows: boolean;
	/**
	 * The `data-block` value of the element a jump to this block lands on. The
	 * blocks behind one switch share the switch's panel, so they share this.
	 */
	anchor: string;
	view: Partial<ChartViews> | null;
	aliases: readonly string[];
};

export const always = (): boolean => true;

export const OVERVIEW = {
	momentum: {
		title: MOMENTUM_TITLE,
		aliases: ["win probability"],
		shows: ({ game, players }) =>
			duelMomentum({
				players,
				// Which seat leads flips the curve, not whether there is one.
				leadPlayerId: null,
				totalTurns: game.game_details.total_turns,
				yieldHistory: game.yield_history,
				playerHistory: game.player_history,
			}) !== null,
	},
	nations: { title: "Nations", shows: always },
	metrics: { title: "Key Metrics", shows: always },
} satisfies Record<string, BlockEntry>;

/** The anchor of one of Overview's own blocks. */
export function overviewAnchor(id: keyof typeof OVERVIEW): string {
	return blockAnchor("overview", id);
}

export function resolveBlocks(
	tab: GameTabId,
	entries: Record<string, BlockEntry>,
	ctx: BlockContext,
): Record<string, TabBlock> {
	return Object.fromEntries(
		Object.entries(entries).map(([id, entry]): [string, TabBlock] => [
			id,
			{
				title: typeof entry.title === "string" ? entry.title : entry.title(ctx),
				get shows() {
					return entry.shows(ctx);
				},
				anchor: blockAnchor(tab, entry.view ? "switch" : id),
				view: entry.view ?? null,
				aliases: entry.aliases ?? [],
			},
		]),
	);
}
