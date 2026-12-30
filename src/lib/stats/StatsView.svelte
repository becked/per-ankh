<script lang="ts">
	// Stats catalog renderer. Renders a ChartBundleCore as category subtabs
	// (styled like the game-detail tabs); each category shows a single
	// column of full-width ChartContainers, matching the game-detail chart
	// UI (in-chart titles + fullscreen-expand). The active category lives
	// in ?category (controlled: value derived from the URL, change → goto).

	import { Tabs } from "bits-ui";
	import type { Snippet } from "svelte";
	import type { ChartOption } from "$lib/echarts";
	import { goto } from "$app/navigation";
	import { page } from "$app/state";
	import ChartContainer from "$lib/ChartContainer.svelte";
	import YieldsStatsPanel from "./YieldsStatsPanel.svelte";
	import GameLengthPanel from "./GameLengthPanel.svelte";
	import FamilyKeepsPanel from "./FamilyKeepsPanel.svelte";
	import RecordsPanel from "./RecordsPanel.svelte";
	import FamilyStatsPanel from "./FamilyStatsPanel.svelte";
	import LawsStatsPanel from "./LawsStatsPanel.svelte";
	import LeadersStatsPanel from "./LeadersStatsPanel.svelte";
	import PromotionPicksPanel from "./PromotionPicksPanel.svelte";
	import TechStatsPanel from "./TechStatsPanel.svelte";
	import TurnOrderPanel from "./TurnOrderPanel.svelte";
	import WondersStatsPanel from "./WondersStatsPanel.svelte";
	import { CHART_THEME, COMMON_GRID } from "./charts/helpers";
	import { CATEGORIES, CHART_SPECS } from "./charts/registry";
	import {
		nationAvgPointsOption,
		nationWinLossStackedOption,
	} from "./charts/nations";
	import { expansionWinRateOption } from "./charts/cities";
	import type { ChartBundleCore, RecordsBundle, StatsCategory } from "./types";
	import {
		CHART_GRID_CLASS,
		TAB_BAR_CLASS,
		TAB_TRIGGER_CLASS,
	} from "$lib/ui/classes";

	// showNationSelect — whether the per-nation panels (Families, Laws, Tech)
	// carry their own nation dropdown. /stats passes false: that page has a
	// page-level nation facet over the whole bundle, so the panels' own
	// dropdowns would be a second control for the same question. The profile
	// stats tab has no such facet, so it keeps them — there they are the only
	// way to read one nation at a time.
	//
	// countLabel — what one sample on the yields overlay is, which follows the
	// focal mode the bundle was built in and so is the caller's to name. A
	// uploader-focal bundle has one seat per game ("Games"); a humans-focal one
	// has a seat per human player ("Players"), where a one-duel corpus counts 2.
	// Forwarded to YieldsStatsPanel, which is where the tournament stats page
	// passes its own, and to LawsStatsPanel and TurnOrderPanel, whose counts
	// are one per focal seat too.
	//
	// loadRecords — the Records tab's own fetch, since its payload is not in the
	// bundle. The caller owns it because only the caller knows which corpus it
	// is looking at (a slice + nation + recency window on /stats, a user + scope
	// on the profile).
	// Build it with $derived.by reading that selection eagerly, so a change
	// hands the panel a new closure and it refetches.
	//
	// controls — the caller's corpus controls, rendered under the category
	// tabs at the right. /stats passes its facet row here. Above the tabs, the
	// row read as part of the page header rather than as a filter on every
	// category.
	let {
		bundle,
		loadRecords,
		showNationSelect = true,
		countLabel,
		controls,
	}: {
		bundle: ChartBundleCore;
		loadRecords: () => Promise<RecordsBundle>;
		showNationSelect?: boolean;
		countLabel?: string;
		controls?: Snippet;
	} = $props();

	// Group CHART_SPECS by category once at module init. Not reactive —
	// a constant lookup over a static array.
	const SPEC_GROUPS = (() => {
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- one-shot derivation of a static lookup, never mutated reactively
		const map = new Map<StatsCategory, typeof CHART_SPECS>();
		for (const spec of CHART_SPECS) {
			const arr = map.get(spec.category) ?? [];
			arr.push(spec);
			map.set(spec.category, arr);
		}
		return map;
	})();
	// A category earns its tab by having charts, except Records — one bespoke
	// panel with no specs of its own, so it is listed unconditionally.
	//
	// Unconditional and not data-gated: its payload is no longer in the bundle
	// (it is fetched when the tab opens), so there is nothing here to count, and
	// asking the Worker up front just to decide whether to draw a tab would
	// spend the read the split exists to avoid. Yields is already the same
	// bargain — its tab shows over an empty corpus and the panel says so — and
	// RecordsPanel carries the matching empty state.
	const sections = CATEGORIES.map((c) => ({
		id: c.id,
		label: c.label,
		specs: SPEC_GROUPS.get(c.id) ?? [],
	})).filter((s) => s.specs.length > 0 || s.id === "records");

	const validIds = new Set(sections.map((s) => s.id));
	const activeCategory = $derived.by<StatsCategory>(() => {
		const fromUrl = page.url.searchParams.get("category");
		if (fromUrl && validIds.has(fromUrl as StatsCategory)) {
			return fromUrl as StatsCategory;
		}
		return sections[0]?.id ?? "yields";
	});

	async function onCategoryChange(value: string) {
		const next = new URL(page.url);
		next.searchParams.set("category", value);
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- search-param-only update on the current route; URL objects are SvelteKit's documented dynamic-nav API
		await goto(next, { replaceState: true, keepFocus: true, noScroll: true });
	}

	function buildOption(specId: string): ChartOption | null {
		switch (specId) {
			case "nation-winloss-stacked":
				return nationWinLossStackedOption(bundle);
			case "nation-avg-points":
				return nationAvgPointsOption(bundle);
			case "city-expansion-winrate":
				return expansionWinRateOption(bundle);
			default:
				return null;
		}
	}

	// Inject an in-chart ECharts title (text + optional subtext) and make
	// room for it in the grid — mirroring the game-detail charts, which
	// title themselves inside the chart rather than via an HTML heading.
	function titled(
		option: ChartOption | null,
		spec: { title: string; subtitle?: string },
	): ChartOption | null {
		if (!option) return null;
		const grid =
			option.grid && !Array.isArray(option.grid)
				? (option.grid as Record<string, unknown>)
				: COMMON_GRID;
		return {
			...option,
			title: {
				...CHART_THEME.title,
				text: spec.title,
				...(spec.subtitle
					? {
							subtext: spec.subtitle,
							subtextStyle: { color: CHART_THEME.textStyle.color },
						}
					: {}),
			},
			grid: { ...grid, top: spec.subtitle ? 92 : 64 },
		};
	}
</script>

<!-- StatsSkeleton (src/routes/stats/StatsSkeleton.svelte) draws this view as
     /stats renders it while a navigation to /stats is pending: the category
     bar, the controls row and the chart frames. Update it when their layout
     changes. -->
<Tabs.Root value={activeCategory} onValueChange={onCategoryChange}>
	<Tabs.List class={TAB_BAR_CLASS}>
		{#each sections as s (s.id)}
			<Tabs.Trigger value={s.id} class={TAB_TRIGGER_CLASS}
				>{s.label}</Tabs.Trigger
			>
		{/each}
	</Tabs.List>

	{#if controls}
		<div class="mb-4 flex justify-end">{@render controls()}</div>
	{/if}

	{#each sections as section (section.id)}
		<Tabs.Content value={section.id} class="px-4 pb-4">
			{#if section.id === "yields"}
				<YieldsStatsPanel {bundle} {countLabel} toolbarFlush />
			{:else if section.id === "length"}
				<GameLengthPanel {bundle} />
			{:else if section.id === "turn-order"}
				<TurnOrderPanel {bundle} {countLabel} toolbarFlush />
			{:else if section.id === "records"}
				<RecordsPanel
					load={loadRecords}
					active={activeCategory === "records"}
					{countLabel}
					toolbarFlush
				/>
			{:else if section.id === "families"}
				<FamilyStatsPanel {bundle} {showNationSelect} toolbarFlush />
			{:else if section.id === "family-fielded"}
				<FamilyKeepsPanel {bundle} {showNationSelect} toolbarFlush />
			{:else if section.id === "leaders"}
				<LeadersStatsPanel {bundle} />
			{:else if section.id === "wonders"}
				<WondersStatsPanel {bundle} />
			{:else if section.id === "laws"}
				<LawsStatsPanel {bundle} {showNationSelect} {countLabel} toolbarFlush />
			{:else if section.id === "tech"}
				<TechStatsPanel {bundle} {showNationSelect} toolbarFlush />
			{:else if section.id === "units"}
				<PromotionPicksPanel {bundle} />
			{:else}
				<div class={CHART_GRID_CLASS}>
					{#each section.specs as spec (spec.id)}
						{#if spec.hasData(bundle)}
							{@const opt = titled(buildOption(spec.id), spec)}
							{#if opt}
								<ChartContainer
									option={opt}
									height={spec.height?.(bundle) ?? "400px"}
									title={spec.title}
								/>
							{/if}
						{:else}
							<p class="p-8 text-center italic text-tan opacity-60">
								Not enough data.
							</p>
						{/if}
					{/each}
				</div>
			{/if}
		</Tabs.Content>
	{/each}
</Tabs.Root>
