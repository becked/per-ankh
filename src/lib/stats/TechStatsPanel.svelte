<script lang="ts">
	// Tech category: the Tech picks panel, then one nation selector (default All
	// nations) driving both the "First tech researched" and "Tech timing" charts.
	// Tech picks covers every nation, so it is above the selector. The charts are
	// per-nation because each nation starts with different techs, which open
	// different research paths.

	import ChartContainer from "$lib/ChartContainer.svelte";
	import NationSelect from "./NationSelect.svelte";
	import TechPicksPanel from "./TechPicksPanel.svelte";
	import type { ChartBundleCore } from "./types";
	import {
		techNations,
		techFirstOption,
		techTimingOption,
	} from "./charts/tech";
	import { ALL_NATIONS } from "./charts/helpers";
	import { CHART_GRID_CLASS } from "$lib/ui/classes";

	// showNationSelect — false where the page owns a nation control of its own
	// (/stats); the panel then renders the cross-nation aggregate, which is the
	// only reading left once the page has chosen the nation. StatsView decides
	// it and says why, and passes toolbarFlush on to that selector.
	let {
		bundle,
		showNationSelect = true,
		toolbarFlush = false,
	}: {
		bundle: ChartBundleCore;
		showNationSelect?: boolean;
		toolbarFlush?: boolean;
	} = $props();

	const nations = $derived(techNations(bundle));
	// Selector options: the cross-nation aggregate first, then each nation.
	const options = $derived([ALL_NATIONS, ...nations]);
	// Defaults to the "All nations" aggregate until the user picks, or if a
	// scope change drops the chosen one.
	let chosen = $state<string | null>(null);
	const nation = $derived(
		chosen && options.includes(chosen) ? chosen : ALL_NATIONS,
	);

	// ~26px per row so the bars/labels aren't crammed (matches Law adoption).
	// Cap mirrors each option builder's row slice (first: 15, timing: 25).
	const rowHeight = (n: number, cap: number) =>
		`${Math.max(Math.min(n, cap), 1) * 26 + 130}px`;
	const firstHeight = $derived(
		rowHeight(bundle.techFirst.filter((r) => r.nation === nation).length, 15),
	);
	const timingHeight = $derived(
		rowHeight(bundle.techTiming.filter((r) => r.nation === nation).length, 25),
	);
</script>

{#if bundle.techTiming.length === 0 && bundle.techFirst.length === 0}
	<p class="p-8 text-center italic text-brown">No tech data available.</p>
{:else}
	<TechPicksPanel {bundle} />

	{#if showNationSelect}
		<NationSelect
			value={nation}
			{options}
			onChange={(v) => (chosen = v)}
			{toolbarFlush}
		/>
	{/if}

	<div class={CHART_GRID_CLASS}>
		<ChartContainer
			option={techFirstOption(bundle, nation)}
			height={firstHeight}
			title="First tech researched"
		/>
		<ChartContainer
			option={techTimingOption(bundle, nation)}
			height={timingHeight}
			title="Tech timing"
		/>
	</div>
{/if}
