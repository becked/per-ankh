// The tabs of a game's analysis, shared by the views that show them, such as
// the analyst view's tab strip (/games/[id]). GameTab renders one tab by its
// id; this module holds the list of tabs, and the state they keep across tabs.
import { getContext, setContext } from "svelte";
import type { FullGameData } from "$lib/parser/types";
import {
	PLAYER_CHART_KEYS,
	createDefaultChartFilters,
	createDefaultTableStates,
	createDefaultCityVisibleColumns,
	createDefaultSelection,
} from "./helpers";
import type { SpriteCategory, TimelineCategory } from "./helpers";

// The URL hash names (#military). A shared link carries them, so they don't
// follow the label: the Yields tab's id is `economics`.
export type GameTabId =
	| "overview"
	| "events"
	| "laws"
	| "techs"
	| "orders"
	| "economics"
	| "military"
	| "cities"
	| "economy"
	| "wonders"
	| "families"
	| "religion"
	| "specialists"
	| "settings";

type GameTabEntry = {
	id: GameTabId;
	label: string;
	// The map view's menu icon for the tab, a baked sprite.
	icon: { category: SpriteCategory; value: string };
};

// In display order.
export const GAME_TABS: GameTabEntry[] = [
	{
		id: "overview",
		label: "Overview",
		icon: { category: "icons", value: "ACHIEVEMENT_WIN" },
	},
	// Timeline tab hidden pending redesign
	// { id: "timeline", label: "Timeline" },
	{
		id: "events",
		label: "Events",
		icon: { category: "icons", value: "REPLAY" },
	},
	{
		id: "laws",
		label: "Laws",
		icon: { category: "icons", value: "LAWS_Normal" },
	},
	{
		id: "techs",
		label: "Techs",
		icon: { category: "icons", value: "TECHS_Normal" },
	},
	{
		id: "orders",
		label: "Orders",
		icon: { category: "yields", value: "YIELD_ORDERS" },
	},
	{
		id: "economics",
		label: "Yields",
		icon: { category: "icons", value: "STATS" },
	},
	{
		id: "military",
		label: "Military",
		icon: { category: "icons", value: "MILITARY" },
	},
	{
		id: "cities",
		label: "Cities",
		icon: { category: "icons", value: "CITY_FOUNDED" },
	},
	{
		id: "economy",
		label: "Economy",
		icon: { category: "icons", value: "IMPROVEMENT_FINISHED" },
	},
	{
		id: "wonders",
		label: "Wonders",
		icon: { category: "improvements", value: "IMPROVEMENT_PYRAMIDS" },
	},
	{
		id: "families",
		label: "Families",
		icon: { category: "icons", value: "RELATIONSHIPS" },
	},
	{
		id: "religion",
		label: "Religion",
		icon: { category: "religions", value: "RELIGION_FOUNDED" },
	},
	{
		id: "specialists",
		label: "Specialists",
		icon: { category: "specialists", value: "SPECIALIST_PHILOSOPHER" },
	},
	{
		id: "settings",
		label: "Settings",
		icon: { category: "icons", value: "TOOL_SETTINGS" },
	},
];

// Tabs that have been renamed or folded into another, so links shared before
// the change still land somewhere. A hash with no matching tab renders an
// empty tab pane, and #improvements and #leaders were shareable links for as
// long as their tabs existed. The Leaders tab's content now opens the
// Families tab.
const RENAMED_TABS: Record<string, GameTabId> = {
	improvements: "economy",
	leaders: "families",
};

// The tab a hash names, following renames.
export function resolveTabId(id: string): string {
	return RENAMED_TABS[id] ?? id;
}

// The positions of the switches that swap one chart or list for another. An
// entry in tab-blocks.ts names the position that shows its chart.
export type TechsView = "cumulative" | "rate" | "techs";
export type EconomyView =
	"gdp" | "maintenance" | "territory" | "cities" | "workers";
export type EventsView = "events" | "pins";
export type ChartViews = {
	techs: TechsView;
	economy: EconomyView;
	events: EventsView;
};

// The `data-block` value of one place in a tab, which a jump scrolls to.
export function blockAnchor(tab: GameTabId, block: string): string {
	return `${tab}-${block}`;
}

// The anchor of a tab's main table where that table has no title, and so no
// entry in tab-blocks.ts.
export function tableAnchor(tab: GameTabId): string {
	return blockAnchor(tab, "table");
}

// What a Find result opens.
export type FindTarget = {
	tab: GameTabId;
	// Null for the top of the tab.
	anchor: string | null;
	// The switch position that shows it, for a chart behind a switch.
	view: Partial<ChartViews> | null;
};

// Where in a tab GameTab scrolls to. A new object scrolls again, so picking
// the same result twice works.
export type TabOpening = {
	// Null for the top of the tab.
	anchor: string | null;
	// Whether the place also takes the keyboard focus.
	focus: boolean;
	// The scroll position to go back to, in place of the anchor.
	scrollTop?: number;
};

// Where the reader is in the analysis view, kept on the history entries a Find
// result makes, so Back returns to the place it was picked from.
export type GamePlace = {
	tab: GameTabId;
	views: Partial<ChartViews>;
	opening: TabOpening;
};

// The filter and table state the tabs bind: chart selections, switch
// positions, table search and sort, the Cities tab's visible columns. It has to
// outlive any one tab, so the view hosting the tabs owns it — switching tabs,
// or reopening a lightbox, keeps it. The host constructs one while it
// initialises (the effects that seed the default chart selections belong to the
// host component) and provides it via context, which is how each GameTab below
// it binds to it.
export class GameTabState {
	chartFilters = $state(createDefaultChartFilters());
	views = $state<ChartViews>({
		techs: "cumulative",
		economy: "gdp",
		events: "events",
	});
	tables = $state(createDefaultTableStates());
	cityVisibleColumns = $state(createDefaultCityVisibleColumns());
	// TimelineTab's, kept for when that tab returns (hidden pending redesign;
	// see GameTab).
	timelineFilters = $state<Record<TimelineCategory, boolean>>({
		tech: true,
		law: true,
		city: true,
		religion: false,
		wonder: false,
		battle: false,
	});

	constructor(game: () => FullGameData) {
		$effect(() => {
			const playerHistory = game().player_history;
			if (playerHistory) {
				const defaultSelection = createDefaultSelection(playerHistory);
				for (const key of PLAYER_CHART_KEYS) {
					this.chartFilters[key] = { ...defaultSelection };
				}
			}
		});

		$effect(() => {
			const lawAdoptionHistory = game().law_adoption_history;
			if (lawAdoptionHistory) {
				this.chartFilters.laws = createDefaultSelection(lawAdoptionHistory);
			}
		});

		$effect(() => {
			const techDiscoveryHistory = game().tech_discovery_history;
			if (techDiscoveryHistory) {
				this.chartFilters.techs = createDefaultSelection(techDiscoveryHistory);
			}
		});
	}
}

const KEY = Symbol("game-tab-state");

export function setGameTabState(state: GameTabState): GameTabState {
	return setContext(KEY, state);
}

export function getGameTabState(): GameTabState {
	return getContext(KEY);
}
