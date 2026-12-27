// The titled charts and tables of each analysis tab, declared once. The Find
// dialog reads them to list what a game's tabs hold, and each tab reads its
// own for its headings, chart titles, switch labels and show/hide decisions.
//
// A block is listed when its title is the same in every game. One titled by a
// nation, a religion or a culture level is not, nor is a sub-heading inside a
// block.
//
// Loaded on demand, by the tabs and the dialog. Importing a value from here in
// a module the route loads first (GameTab, OverviewTab) would put every tab's
// rules in the route's bundle.
import type { FullGameData } from "$lib/parser/types";
import { SETUP_SECTIONS } from "$lib/generated/game-setup-sections";
import { nationalWealth, playerEconomies } from "./economy";
import { familyOpinionSeries } from "./families";
import type { GameTabId } from "./game-tabs.svelte";
import {
	YIELD_CHART_CONFIG,
	cumulativeIsGameTotal,
	dynastyLeaders,
	finalYieldRate,
	ownedByPlayer,
	type DetailPlayer,
} from "./helpers";
import { hasMapPins } from "./map-pins";
import {
	OVERVIEW,
	always,
	resolveBlocks,
	type BlockContext,
	type BlockEntry,
	type TabBlock,
} from "./overview-blocks";
import { gameSetupSections } from "./setup-sections";
import { specialistInfo } from "./specialists";
import { hasVictoryPoints } from "./victory-points";

type BlockEntries = Record<string, BlockEntry>;

const hasPlayerHistory = ({ game }: BlockContext): boolean =>
	game.player_history.length > 0;

const hasYieldSeries =
	(yieldType: string) =>
	({ game }: BlockContext): boolean =>
		game.yield_history.some((y) => y.yield_type === yieldType);

const isSeat = (players: DetailPlayer[], xmlId: number): boolean =>
	players.some((p) => p.playerId === xmlId);

// The side-by-side panels compare exactly two sides.
const isDuel = ({ players }: BlockContext): boolean => players.length === 2;

const EVENTS = {
	victoryPoints: {
		title: "Victory Points",
		aliases: ["vp"],
		shows: (ctx) =>
			hasVictoryPoints(ctx.game.game_details.victory_conditions) &&
			hasPlayerHistory(ctx),
	},
	log: {
		title: "Events",
		aliases: ["log"],
		shows: ({ game }) => game.event_logs.length > 0,
		view: { events: "events" },
	},
	pins: {
		title: "Map Pins",
		shows: ({ game }) => hasMapPins(game),
		view: { events: "pins" },
	},
} satisfies BlockEntries;

const LAWS = {
	adoption: {
		title: "Law Adoption Over Time",
		shows: ({ game }) => game.law_adoption_history.length > 0,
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

const ORDERS = {
	orders: { title: "Orders", shows: hasYieldSeries("YIELD_ORDERS") },
	legitimacy: { title: "Legitimacy", shows: hasPlayerHistory },
} satisfies BlockEntries;

const YIELD_ALIASES: Record<string, readonly string[]> = {
	YIELD_MONEY: ["gold"],
};

const YIELDS: BlockEntries = Object.fromEntries(
	YIELD_CHART_CONFIG.map((config) => [
		config.yieldType,
		{
			title: config.title,
			shows: hasYieldSeries(config.yieldType),
			aliases: YIELD_ALIASES[config.yieldType],
		},
	]),
);

const MILITARY = {
	power: {
		title: "Military Power",
		aliases: ["army"],
		shows: hasPlayerHistory,
	},
	// In any game but a duel these two are columns of each nation's own card.
	built: { title: "Military Built", shows: isDuel },
	endingArmy: {
		title: "Ending Army",
		shows: (ctx) => isDuel(ctx) && (ctx.game.units ?? []).length > 0,
	},
	produced: {
		title: "Units Produced",
		shows: ({ game }) => game.units_produced.length > 0,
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
		shows: ({ game }) => game.tile_ownership_history.length > 0,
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
		shows: ({ game, players }) =>
			nationalWealth(
				game.player_resources ?? [],
				game.yield_price_history ?? [],
				players,
				game.game_details.total_turns,
			).some((w) => w.components.length > 0),
	},
	built: { title: "Built", shows: always },
	improvementsBuilt: { title: "Improvements built", shows: isDuel },
	workerTurns: { title: "Worker-turns spent", shows: isDuel },
	projects: {
		title: "Projects completed",
		// None on a 2.12.0 or older blob, which carries no projects at all.
		shows: ({ game, players }) =>
			(game.projects_produced ?? []).some((r) =>
				isSeat(players, r.player_xml_id),
			),
	},
	improvements: { title: "Every improvement", shows: always },
} satisfies BlockEntries;

const hasRuler = ({ game, players }: BlockContext): boolean =>
	players.some(
		(p) => dynastyLeaders(game.characters ?? [], p.playerId).length > 0,
	);

const FAMILIES = {
	succession: {
		title: "Succession",
		aliases: ["leaders", "rulers"],
		shows: hasRuler,
	},
	legitimacy: {
		title: "Legitimacy",
		shows: (ctx) => hasRuler(ctx) && hasPlayerHistory(ctx),
	},
	opinionTurns: {
		title: "Turns by family opinion",
		shows: ({ game, players }) =>
			familyOpinionSeries(
				game.family_opinion_history ?? [],
				players,
				game.game_details.total_turns,
			).some((s) => s.points.length > 0),
	},
	workerTurns: {
		title: "Worker-turns by family",
		shows: ({ game, players }) =>
			playerEconomies(
				players,
				game.improvement_data.improvements,
				game.city_statistics.cities,
				game.units ?? [],
			).some((eco) => eco.byFamily.length > 0),
	},
} satisfies BlockEntries;

const staffedSeats = ({ game, players }: BlockContext): DetailPlayer[] =>
	players.filter((p) =>
		ownedByPlayer(
			game.improvement_data.improvements,
			p,
			(i) => i.owner_player_xml_id,
			(i) => i.nation,
		).some((i) => specialistInfo(i.specialist) != null),
	);

const SPECIALISTS = {
	byLevel: {
		title: "Specialists by level",
		shows: (ctx) => staffedSeats(ctx).length > 0,
	},
	slots: {
		title: "Slots filled",
		shows: (ctx) => staffedSeats(ctx).length > 0,
	},
	sideBySide: {
		title: "Side by side",
		shows: (ctx) => staffedSeats(ctx).length === 2,
	},
} satisfies BlockEntries;

const SETTINGS: BlockEntries = {
	...Object.fromEntries(
		SETUP_SECTIONS.map(({ key, label }): [string, BlockEntry] => [
			key,
			{
				title: label,
				shows: ({ game }) =>
					gameSetupSections(game.game_details).some((s) => s.key === key),
			},
		]),
	),
	players: { title: "Players", shows: always },
};

const TAB_BLOCKS = {
	overview: OVERVIEW,
	events: EVENTS,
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
} satisfies Record<GameTabId, BlockEntries>;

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
	return resolveBlocks(tab, TAB_BLOCKS[tab], {
		game,
		players,
	}) as TabBlocks<T>;
}
