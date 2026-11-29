<script lang="ts">
	// Turn order category: how the focal seats fared by where they sat in the
	// turn order — moved first, in between, moved last — with each row's wins
	// split by the victory they were won with.
	//
	// A panel rather than a registry spec because it carries selectors, the
	// reason GameLengthPanel and LeadersStatsPanel are panels. Two surfaces
	// render it the same way, as they do GameLengthPanel: the stats catalog
	// (StatsView) and the tournament stats page.
	//
	// The selection is local state, not URL params, for the reason
	// LeaderArchetypesPanel gives: it is a reading of one chart, and ?category
	// already owns the part of the URL this tab is addressed by.
	//
	// The composition switch shows only when the bundle has more than one
	// composition. A /stats slice already fixes it, and a switch of one item
	// would repeat that page-level facet, which is why StatsView's
	// showNationSelect drops the per-nation dropdowns there.
	//
	// toolbarFlush pulls the sticky chip toolbar out of a container's px-4, as
	// it does on the sibling panels: StatsView pads its tab content and opts
	// in, and the unpadded tournament stats page leaves it off.

	import ChartContainer from "$lib/ChartContainer.svelte";
	import SegmentedChips from "$lib/ui/SegmentedChips.svelte";
	import SegmentedSwitch from "$lib/ui/SegmentedSwitch.svelte";
	import { barChartHeight } from "./charts/helpers";
	import {
		openingChips,
		TURN_ORDER_TITLE,
		turnOrderCompositions,
		turnOrderOption,
		turnOrderRows,
		turnStyleChips,
		type OpeningKey,
		type TurnOrderComposition,
	} from "./charts/turn-order";
	import { compositionLabel } from "./global-facets";
	import { TURN_ORDER_POSITIONS } from "./turn-order";
	import type { ChartBundleCore } from "./types";

	// countLabel names one sample: a game on a profile, whose one focal seat is
	// the owner's, and a player on /stats and a tournament, where every human
	// seat is focal.
	let {
		bundle,
		countLabel,
		toolbarFlush = false,
	}: {
		bundle: ChartBundleCore;
		countLabel?: string;
		toolbarFlush?: boolean;
	} = $props();

	const cells = $derived(bundle.turnOrder);
	const compositions = $derived(turnOrderCompositions(cells));

	// Annotated, not inferred: each starts unset and resolves against what the
	// bundle carries, so a choice the current bundle cannot honour falls back
	// rather than lighting nothing.
	let chosenComposition = $state<TurnOrderComposition | null>(null);
	let chosenStyle = $state<string | null>(null);
	let chosenOpening = $state<OpeningKey | null>(null);

	const composition = $derived(
		chosenComposition !== null && compositions.includes(chosenComposition)
			? chosenComposition
			: (compositions[0] ?? null),
	);
	const styleChips = $derived(
		composition === null ? [] : turnStyleChips(cells, composition),
	);
	const openings = $derived(
		composition === null ? [] : openingChips(cells, composition),
	);
	const turnStyle = $derived(
		styleChips.some((c) => c.key === chosenStyle) ? chosenStyle : null,
	);
	const opening = $derived(
		openings.some((c) => c.key === chosenOpening) ? chosenOpening : null,
	);

	const rows = $derived(
		composition === null
			? []
			: turnOrderRows(cells, { composition, turnStyle, opening }),
	);

	// Sized for every position whatever the selection holds, so switching
	// from a duel's two rows to an FFA's three doesn't resize the panel under
	// the pointer: barChartHeight's rows and margins, plus the in-chart
	// title's 24px and the legend's 12px under the axis.
	const HEIGHT = `calc(${barChartHeight(TURN_ORDER_POSITIONS.length)} + 36px)`;
</script>

{#if composition === null}
	<p class="p-8 text-center italic text-tan opacity-60">
		No decided games with a recorded turn order.
	</p>
{:else}
	{#if compositions.length > 1}
		<SegmentedSwitch
			items={compositions.map((c) => ({ key: c, label: compositionLabel(c) }))}
			value={composition}
			onChange={(key) => (chosenComposition = key)}
			ariaLabel="Game mode"
			class="mb-3 w-fit"
		/>
	{/if}

	<div
		class="sticky top-1 z-10 mb-4 flex w-fit flex-wrap items-center gap-x-6 gap-y-2 rounded-lg border border-surface bg-surface-sunken p-2 shadow-lg {toolbarFlush
			? '-ml-4'
			: ''}"
	>
		<div class="flex items-center gap-2">
			<span class="text-xs text-tan">Turn style</span>
			<SegmentedChips
				items={styleChips}
				value={turnStyle}
				onChange={(key) => (chosenStyle = key)}
				ariaLabel="Turn style"
			/>
		</div>
		<div class="flex items-center gap-2">
			<span class="text-xs text-tan">Simultaneous turns</span>
			<SegmentedChips
				items={openings}
				value={opening}
				onChange={(key) => (chosenOpening = key)}
				ariaLabel="Simultaneous turns"
			/>
		</div>
	</div>

	{#if rows.length > 0}
		<ChartContainer
			option={turnOrderOption(rows, countLabel)}
			height={HEIGHT}
			title={TURN_ORDER_TITLE}
		/>
	{:else}
		<p class="p-8 text-center italic text-tan opacity-60">
			No decided games match this selection.
		</p>
	{/if}
{/if}
