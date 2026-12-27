<script lang="ts">
	import type { YieldHistory } from "$lib/types/YieldHistory";
	import { ToggleGroup } from "bits-ui";
	import ChartContainer from "$lib/ChartContainer.svelte";
	import {
		CHART_GRID_CLASS,
		STICKY_TOOLBAR_CLASS,
		TOGGLE_ITEM_CLASS,
	} from "$lib/ui/classes";
	import {
		type ChartFilterKey,
		type YieldMode,
		YIELD_CHART_CONFIG,
		createYieldChartOption,
	} from "./helpers";

	import type { TabBlocks } from "./tab-blocks";

	let {
		blocks,
		allYields,
		chartFilters = $bindable<Record<ChartFilterKey, Record<string, boolean>>>(
			{} as Record<ChartFilterKey, Record<string, boolean>>,
		),
		openAtYield = null,
	}: {
		blocks: TabBlocks<"economics">;
		allYields: YieldHistory[];
		chartFilters?: Record<ChartFilterKey, Record<string, boolean>>;
		// The yield to open at, for a host that came in through one — the map
		// view's yield strip, whose Money slot would otherwise open the stack
		// eight charts above the one it names. Null leaves the scroll
		// alone: on the analyst view's long page, SectionScroll does it.
		openAtYield?: string | null;
	} = $props();

	let yieldMode = $state<YieldMode>("rate");
	let stack = $state<HTMLDivElement | null>(null);

	// The chart is scrolled to rather than moved to the front: every yield keeps
	// the position it has in the analyst view's tab, and its neighbours stay a
	// scroll away. Nothing scrolls when the stack holds no chart for the yield:
	// the current parser writes a series for every yield the stack charts
	// (SHARE_YIELD_TYPES), so what reaches that is a blob a parser stored before
	// it did.
	//
	// On the next frame, not this one: the map view renders this tab inside a
	// <dialog> that is display:none until showModal() (FullscreenDialog), and
	// an element with no layout box can't be scrolled to. The frame callback
	// runs after the dialog has opened whichever order the two effects take.
	$effect(() => {
		if (!openAtYield || !stack) return;
		const target = stack.querySelector(`[data-yield-type="${openAtYield}"]`);
		if (!target) return;
		const frame = requestAnimationFrame(() =>
			target.scrollIntoView({ block: "start" }),
		);
		return () => cancelAnimationFrame(frame);
	});
</script>

<div
	bind:this={stack}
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
				     gap the charts keep between themselves. -->
					<div
						data-yield-type={config.yieldType}
						data-block={block.anchor}
						class="scroll-mt-20"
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
