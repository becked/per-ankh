<script lang="ts">
	import type { YieldHistory } from "$lib/types/YieldHistory";
	import type { FullGameData } from "$lib/parser/types";
	import { ToggleGroup } from "bits-ui";
	import ChartContainer from "$lib/ChartContainer.svelte";
	import {
		CHART_GRID_CLASS,
		STICKY_TOOLBAR_CLASS,
		TOGGLE_ITEM_CLASS,
	} from "$lib/ui/classes";
	import { tabBlocks } from "./tab-blocks";
	import {
		type ChartFilterKey,
		type DetailPlayer,
		type YieldMode,
		YIELD_CHART_CONFIG,
		createYieldChartOption,
	} from "./helpers";

	let {
		game,
		players,
		allYields,
		chartFilters = $bindable<Record<ChartFilterKey, Record<string, boolean>>>(
			{} as Record<ChartFilterKey, Record<string, boolean>>,
		),
	}: {
		game: FullGameData;
		players: DetailPlayer[];
		allYields: YieldHistory[];
		chartFilters?: Record<ChartFilterKey, Record<string, boolean>>;
	} = $props();

	let yieldMode = $state<YieldMode>("rate");

	const blocks = $derived(tabBlocks("economics", game, players));
</script>

<div
	class="rounded-lg p-4"
	style="background-color: rgb(var(--color-surface));"
>
	<!-- Sticky, so a chart scrolled to would land under it: the scroll-mt on
	     each chart below is measured from this box's rendered height, and a
	     change to its padding, border or type size means re-measuring it. -->
	<div class="{STICKY_TOOLBAR_CLASS} -ml-4 mb-4 flex-wrap gap-3">
		<!-- Not SegmentedChips: a group in a toolbar rather than a control of
		     its own, so it reads TOGGLE_ITEM_CLASS directly. -->
		<ToggleGroup.Root
			type="single"
			value={yieldMode}
			onValueChange={(v) => {
				if (v) yieldMode = v as YieldMode;
			}}
			class="flex overflow-hidden rounded"
		>
			<ToggleGroup.Item value="rate" class="rounded-l {TOGGLE_ITEM_CLASS}">
				Per Turn
			</ToggleGroup.Item>
			<ToggleGroup.Item
				value="cumulative"
				class="rounded-r {TOGGLE_ITEM_CLASS}"
			>
				Cumulative
			</ToggleGroup.Item>
		</ToggleGroup.Root>
	</div>

	{#if allYields.length === 0}
		<p class="p-8 text-center italic text-tan">No yield data available</p>
	{:else}
		<div class={CHART_GRID_CLASS}>
			{#each YIELD_CHART_CONFIG as config (config.yieldType)}
				{@const block = blocks[config.yieldType]}
				{@const chartOption = createYieldChartOption(
					allYields,
					config.yieldType,
					block.title,
					config.yAxisLabel,
					chartFilters[config.filterKey],
					yieldMode,
				)}
				{#if block.shows && chartOption}
					<!-- scroll-mt clears the sticky mode toggle, which the chart
				     scrolled to would otherwise land under: the toggle's bottom
				     sits 62px into the scroll port, and 80 leaves it about the
				     gap the charts keep between themselves. Both move down by the
				     height of a bar pinned above. -->
					<div
						data-block={block.anchor}
						class="scroll-mt-[calc(5rem+var(--pinned-bar,0px))]"
					>
						<ChartContainer
							option={chartOption}
							height="400px"
							title={block.title}
						/>
					</div>
				{/if}
			{/each}
		</div>
	{/if}
</div>
