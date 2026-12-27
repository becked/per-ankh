// The titled blocks of each analysis tab, declared once. The section list and
// Search read them to say what a game's page holds, and each tab reads its own
// for its headings, chart titles, switch labels and show/hide decisions.
//
// A block is listed when its title is the same in every game. One titled by a
// nation, a religion or a culture level is not, nor is a sub-heading inside a
// block.
//
// The rules run on page load, so this module is in the route's bundle. Import
// nothing here that adds a tab's component or a generated table the route
// doesn't already load, such as economy.ts, families.ts or specialists.ts.
import type { FullGameData } from "$lib/parser/types";
import { duelMomentum, MOMENTUM_TITLE } from "./duel-momentum";
import { GAME_TABS, type ChartViews, type GameTabId } from "./game-tabs.svelte";
import { GDP_COMMODITIES, GDP_MONEY } from "./gdp-basket";
import {
	YIELD_CHART_CONFIG,
	classifyUnit,
	cumulativeIsGameTotal,
	dynastyLeaders,
	finalYieldRate,
	lawAdoptions,
	ownedByPlayer,
	producedUnits,
	type DetailPlayer,
	type YieldChartType,
} from "./helpers";
import { hasVictoryPoints } from "./victory-points";

type BlockContext = { game: FullGameData; players: DetailPlayer[] };

type BlockEntry = {
	title: string | ((ctx: BlockContext) => string);
	shows: (ctx: BlockContext) => boolean;
	/** For a chart behind a switch: the one switch, at the position showing it. */
	view?: Partial<ChartViews>;
};

type BlockEntries = Record<string, BlockEntry>;

const always = (): boolean => true;

const hasPlayerHistory = ({ game }: BlockContext): boolean =>
	game.player_history.length > 0;

const hasYieldSeries =
	(yieldType: string) =>
	({ game }: BlockContext): boolean =>
		game.yield_history.some((y) => y.yield_type === yieldType);

const isSeat = (players: DetailPlayer[], xmlId: number): boolean =>
	players.some((p) => p.playerId === xmlId);

const OVERVIEW = {
	momentum: {
		title: MOMENTUM_TITLE,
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
} satisfies BlockEntries;

const LAWS = {
	adoption: {
		title: "Law Adoption Over Time",
		shows: ({ game }) => game.law_adoption_history.length > 0,
	},
	byTurn: {
		title: "Laws by Turn",
		shows: ({ game }) => lawAdoptions(game.law_adoption_history).length > 0,
	},
} satisfies BlockEntries;

const hasTechDiscoveries = ({ game }: BlockContext): boolean =>
	game.tech_discovery_history.length > 0;

const TECHS = {
	cumulative: {
		// "Total" only where the save recorded the game's own total.
		title: ({ game }) =>
			cumulativeIsGameTotal(game.yield_history, "YIELD_SCIENCE")
				? "Science Total"
				: "Science Cumulative",
		shows: hasTechDiscoveries,
		view: { techs: "cumulative" },
	},
	rate: {
		title: "Science per Turn",
		shows: hasTechDiscoveries,
		view: { techs: "rate" },
	},
	techs: {
		title: "Techs over Time",
		shows: hasTechDiscoveries,
		view: { techs: "techs" },
	},
	byTurn: {
		title: "Techs by Turn",
		shows: ({ game }) => game.completed_techs.length > 0,
	},
	sources: {
		title: "Science Sources",
		// A breakdown's total is the seat's final science rate.
		shows: ({ game, players }) =>
			players.some(
				(p) =>
					(finalYieldRate(game.yield_history, p, "YIELD_SCIENCE") ?? 0) !== 0,
			),
	},
	draws: {
		title: "Tech draws",
		shows: ({ game, players }) =>
			(game.tech_choices ?? []).some((c) => isSeat(players, c.player_xml_id)),
	},
} satisfies BlockEntries;

const LEGITIMACY_TITLE = "Legitimacy";

const ORDERS = {
	orders: { title: "Orders", shows: hasYieldSeries("YIELD_ORDERS") },
	legitimacy: { title: LEGITIMACY_TITLE, shows: hasPlayerHistory },
	endingOrders: { title: "Ending Orders", shows: always },
	endingLegitimacy: { title: "Ending Legitimacy", shows: always },
} satisfies BlockEntries;

const YIELDS = Object.fromEntries(
	YIELD_CHART_CONFIG.map((config) => [
		config.yieldType,
		{ title: config.title, shows: hasYieldSeries(config.yieldType) },
	]),
) as Record<YieldChartType, BlockEntry>;

// A duel compares its two seats even when one built nothing. Any other game
// gets a card per nation that has a combat unit to list.
const hasMilitaryBuilt = ({ game, players }: BlockContext): boolean =>
	players.length === 2 ||
	players.some(
		(p) =>
			ownedByPlayer(
				game.units_produced,
				p,
				(u) => u.player_id,
				(u) => u.nation,
			).some((u) => classifyUnit(u.unit_type) !== null) ||
			(game.units ?? []).some(
				(u) =>
					u.player_xml_id === p.playerId && classifyUnit(u.unit_type) !== null,
			),
	);

const MILITARY = {
	power: {
		title: "Military Power",
		shows: hasPlayerHistory,
	},
	built: { title: "Military Built", shows: hasMilitaryBuilt },
	endingArmy: {
		title: "Ending Army",
		shows: (ctx) => hasMilitaryBuilt(ctx) && (ctx.game.units ?? []).length > 0,
	},
} satisfies BlockEntries;

const ECONOMY = {
	gdp: {
		title: "GDP",
		shows: ({ game }) => (game.yield_price_history ?? []).length > 0,
		view: { economy: "gdp" },
	},
	maintenance: {
		title: "Maintenance",
		shows: always,
		view: { economy: "maintenance" },
	},
	territory: {
		title: "Territory",
		shows: ({ game }) => (game.tile_ownership_history ?? []).length > 0,
		view: { economy: "territory" },
	},
	cities: {
		title: "Cities founded",
		shows: always,
		view: { economy: "cities" },
	},
	workers: {
		title: "Workers built",
		shows: ({ game }) => (game.units ?? []).length > 0,
		view: { economy: "workers" },
	},
	wealth: {
		title: "National wealth",
		// A stockpile of money, or of a commodity the save has a price for.
		shows: ({ game, players }) =>
			(game.player_resources ?? []).some(
				(r) =>
					r.amount !== 0 &&
					isSeat(players, r.player_xml_id) &&
					(r.yield_type === GDP_MONEY ||
						(GDP_COMMODITIES.some((c) => c === r.yield_type) &&
							(game.yield_price_history ?? []).some(
								(p) => p.yield_type === r.yield_type,
							))),
			),
	},
	built: { title: "Built", shows: always },
	civilian: {
		title: "Civilian units",
		shows: ({ game, players }) =>
			players.some(
				(p) => producedUnits(game.units_produced, p, "civilian").length > 0,
			),
	},
} satisfies BlockEntries;

const hasRuler = ({ game, players }: BlockContext): boolean =>
	players.some(
		(p) => dynastyLeaders(game.characters ?? [], p.playerId).length > 0,
	);

const FAMILIES = {
	succession: { title: "Succession", shows: hasRuler },
	legitimacy: {
		title: LEGITIMACY_TITLE,
		shows: (ctx) => hasRuler(ctx) && hasPlayerHistory(ctx),
	},
	opinionTurns: {
		title: "Turns by family opinion",
		// Every opinion falls in a band, so one recorded turn is enough.
		shows: ({ game, players }) =>
			(game.family_opinion_history ?? []).some(
				(row) =>
					row.turn >= 0 &&
					row.turn <= game.game_details.total_turns &&
					isSeat(players, row.player_xml_id),
			),
	},
	workerTurns: {
		title: "Worker-turns by family",
		shows: ({ game, players }) =>
			players.some(
				(p) =>
					ownedByPlayer(
						game.improvement_data.improvements,
						p,
						(i) => i.owner_player_xml_id,
						(i) => i.nation,
					).length > 0,
			),
	},
} satisfies BlockEntries;

// The seats with a specialist on one of their tiles.
const staffedSeats = ({ game, players }: BlockContext): DetailPlayer[] =>
	players.filter((p) =>
		ownedByPlayer(
			game.improvement_data.improvements,
			p,
			(i) => i.owner_player_xml_id,
			(i) => i.nation,
		).some((i) => i.specialist !== null),
	);

const hasSpecialists = (ctx: BlockContext): boolean =>
	staffedSeats(ctx).length > 0;

const SPECIALISTS = {
	byLevel: { title: "Specialists by level", shows: hasSpecialists },
	slots: { title: "Slots filled", shows: hasSpecialists },
	byType: { title: "Specialists by type", shows: hasSpecialists },
} satisfies BlockEntries;

const SETTINGS = {
	players: { title: "Players", shows: always },
} satisfies BlockEntries;

const EVENTS = {
	victoryPoints: {
		title: "Victory Points",
		shows: (ctx) =>
			hasVictoryPoints(ctx.game.game_details.victory_conditions) &&
			hasPlayerHistory(ctx),
	},
	log: {
		title: "Event Log",
		shows: ({ game }) => game.event_logs.length > 0,
		view: { events: "events" },
	},
	// Only where the blob carries a pin. One parsed before 2.30.0 has no `pings`.
	pins: {
		title: "Map Pins",
		shows: ({ game }) => (game.pings ?? []).length > 0,
		view: { events: "pins" },
	},
} satisfies BlockEntries;

const TAB_BLOCKS = {
	overview: OVERVIEW,
	laws: LAWS,
	techs: TECHS,
	orders: ORDERS,
	economics: YIELDS,
	military: MILITARY,
	cities: {},
	economy: ECONOMY,
	wonders: {},
	families: FAMILIES,
	religion: {},
	specialists: SPECIALISTS,
	settings: SETTINGS,
	events: EVENTS,
} satisfies Record<GameTabId, BlockEntries>;

/** One block of a tab, for one game. */
export type TabBlock = {
	title: string;
	shows: boolean;
	/**
	 * The `data-block` value of the element a jump to this block lands on. The
	 * blocks behind one switch share the switch's chart, so they share this.
	 */
	anchor: string;
	view: Partial<ChartViews> | null;
};

/** A tab's blocks by id, so a tab can't name a block that has no entry. */
export type TabBlocks<T extends GameTabId> = Record<
	keyof (typeof TAB_BLOCKS)[T] & string,
	TabBlock
>;

export function tabBlocks<T extends GameTabId>(
	tab: T,
	game: FullGameData,
	players: DetailPlayer[],
): TabBlocks<T> {
	const ctx: BlockContext = { game, players };
	const entries: BlockEntries = TAB_BLOCKS[tab];
	return Object.fromEntries(
		Object.entries(entries).map(([id, entry]): [string, TabBlock] => [
			id,
			{
				title: typeof entry.title === "string" ? entry.title : entry.title(ctx),
				shows: entry.shows(ctx),
				anchor: `${tab}-${entry.view ? "switch" : id}`,
				view: entry.view ?? null,
			},
		]),
	) as TabBlocks<T>;
}

/** A place on the analyst view's long page, which a jump scrolls to. */
export type SectionTarget = {
	tab: GameTabId;
	/** A block's anchor, or null for the section's top. */
	anchor: string | null;
	view: Partial<ChartViews> | null;
};

export type SectionHeading = { key: string; title: string } & SectionTarget;

/** One tab's section, with the headings this game's section holds. */
export type GameSection = {
	id: GameTabId;
	label: string;
	headings: SectionHeading[];
};

/** Every section of the long page, in page order. */
export function gameSections(
	game: FullGameData,
	players: DetailPlayer[],
): GameSection[] {
	return GAME_TABS.map(({ id, label }) => ({
		id,
		label,
		headings: Object.entries<TabBlock>(tabBlocks(id, game, players))
			.filter(([, block]) => block.shows)
			.map(([blockId, { title, anchor, view }]) => ({
				key: `${id}-${blockId}`,
				title,
				tab: id,
				anchor,
				view,
			})),
	}));
}
