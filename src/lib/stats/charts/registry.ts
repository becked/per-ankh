// Chart registry — declarative source of truth for the catalog.
// Adding a chart means: write its option builder under charts/,
// add a ChartSpec entry here, render via StatsView.
//
// Order within a category drives the visual order in the grid.

import type { ChartSpec, StatsCategory } from "../types";
import { barChartHeight } from "./helpers";

export const CATEGORIES: Array<{ id: StatsCategory; label: string }> = [
	{ id: "yields", label: "Yields" },
	{ id: "length", label: "Game length" },
	{ id: "turn-order", label: "Turn order" },
	{ id: "nations", label: "Nations" },
	{ id: "leaders", label: "Leaders" },
	{ id: "wonders", label: "Wonders" },
	{ id: "families", label: "Families" },
	{ id: "family-fielded", label: "Families fielded" },
	{ id: "laws", label: "Laws" },
	{ id: "cities", label: "Cities" },
	{ id: "tech", label: "Tech" },
	{ id: "units", label: "Units" },
	// Records has no chart specs — it's one bespoke panel fetching its own
	// payload, so StatsView lists it unconditionally rather than by spec count.
	{ id: "records", label: "Records" },
];

export const CHART_SPECS: ChartSpec[] = [
	// Nations
	{
		id: "nation-winloss-stacked",
		category: "nations",
		title: "Win rate",
		hasData: (b) => b.nationWinRate.length > 0,
		height: (b) => barChartHeight(b.nationWinRate.length),
	},
	{
		id: "nation-avg-points",
		category: "nations",
		title: "Average final points",
		hasData: (b) => b.nationAvgPoints.length > 0,
		height: (b) => barChartHeight(b.nationAvgPoints.length),
	},
	// Leaders — category anchor only; rendered by LeadersStatsPanel (the
	// starting leader's archetype and traits, plus the every-leader archetype
	// chart and the turn-band switch that cuts it). A panel rather than three
	// specs because that switch has nowhere to live in the generic spec loop —
	// the same reason Laws is a panel.
	{
		id: "leaders",
		category: "leaders",
		title: "Leaders",
		// Required by ChartSpec but never evaluated: StatsView calls hasData only
		// inside its generic spec loop, which this category — like the other
		// panel-rendered anchors — never reaches. LeadersStatsPanel carries a
		// per-chart empty state instead, which it has to anyway: its three
		// charts read three different sources and go empty independently.
		hasData: (b) => b.startingArchetypeWinRate.length > 0,
	},
	// Wonders — category anchor only; rendered by WondersStatsPanel
	{
		id: "wonders",
		category: "wonders",
		title: "Wonders",
		hasData: (b) => b.wonderStats.length > 0,
	},
	// Families — category anchor only; rendered by FamilyStatsPanel
	// (per-nation pick/win bars), not the generic spec loop.
	{
		id: "families",
		category: "families",
		title: "Families",
		hasData: (b) => b.familyByNation.length > 0,
	},
	// Families fielded — category anchor only; rendered by FamilyKeepsPanel. A
	// separate category from Families because it is a choice measured against
	// the pool's chance level, not an outcome measured against a win rate.
	{
		id: "family-fielded",
		category: "family-fielded",
		title: "Families fielded",
		hasData: (b) => b.familyKeeps.overall.rows.length > 0,
	},
	// Yields — category anchor only. The Yields tab is rendered by
	// YieldsStatsPanel (one chart per series), not the generic spec loop,
	// so this entry exists solely to surface the subtab.
	{
		id: "yields",
		category: "yields",
		title: "Yields",
		hasData: (b) => b.yieldCurves.turns.length > 0,
	},
	// Game length — category anchor only; rendered by GameLengthPanel (the four
	// order statistics plus the turn-count histogram). The first category keyed
	// to a per-game fact rather than to a game entity: a second one (victory
	// type, map size) belongs beside it here rather than in a tab of its own.
	{
		id: "length",
		category: "length",
		title: "Game length",
		// Required by ChartSpec but never evaluated: StatsView calls hasData only
		// inside its generic spec loop, which this category — like the other
		// panel-rendered anchors — never reaches. A bundle cached before the field
		// existed is caught by GameLengthPanel's own null branch instead.
		hasData: (b) => b.turnLength != null,
	},
	// Turn order — category anchor only; rendered by TurnOrderPanel (the
	// turn-style dropdown and the game mode toggle that cut one outcome
	// chart). A per-seat fact rather than a per-game one, so it is a category
	// of its own rather than a second chart under Game length.
	{
		id: "turn-order",
		category: "turn-order",
		title: "Turn order",
		// Required by ChartSpec but never evaluated, as for the other
		// panel-rendered anchors: TurnOrderPanel carries its own empty state.
		hasData: (b) => b.turnOrder.length > 0,
	},
	// Laws — category anchor only; rendered by LawsStatsPanel (one nation
	// selector driving both the law-adoption and opening-sequence charts).
	{
		id: "laws",
		category: "laws",
		title: "Laws",
		hasData: (b) => b.lawTiming.length > 0 || b.openingLaws.length > 0,
	},
	// Cities
	{
		id: "city-expansion-winrate",
		category: "cities",
		title: "Win rate by expansion speed",
		hasData: (b) => b.expansionWinRate.length > 0,
	},
	// Tech — category anchor only; rendered by TechStatsPanel (nation selector
	// driving both the first-tech and tech-timing charts), not the spec loop.
	{
		id: "tech",
		category: "tech",
		title: "Tech",
		hasData: (b) => b.techTiming.length > 0 || b.techFirst.length > 0,
	},
	// Units — category anchor only; rendered by UnitsStatsPanel, whose two
	// parts have their own empty states.
	{
		id: "units",
		category: "units",
		title: "Units",
		hasData: (b) => b.promotionPicks.length > 0 || b.unitsBuilt.length > 0,
	},
];
