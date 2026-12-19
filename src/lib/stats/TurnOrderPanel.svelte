<script lang="ts">
	// Turn order category: how the focal seats fared by where they sat in the
	// turn order — first turn, middle turns, last turn — with each row's wins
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
	// The switch is a toggle group in the toolbar beside the turn-style
	// dropdown, on the item tokens the Yields and Records toolbars use, and
	// the dropdown takes the toggle size so the two stand at one height.
	//
	// toolbarFlush pulls the sticky toolbar out of a container's px-4, as
	// it does on the sibling panels: StatsView pads its tab content and opts
	// in, and the unpadded tournament stats page leaves it off.

	import { Toolbar } from "bits-ui";
	import ChartContainer from "$lib/ChartContainer.svelte";
	import { STICKY_TOOLBAR_CLASS, TOGGLE_ITEM_CLASS } from "$lib/ui/classes";
	import Select from "$lib/ui/Select.svelte";
	import { barChartHeight } from "./charts/helpers";
	import {
		ALL_TURN_STYLES,
		TURN_ORDER_TITLE,
		turnOrderCompositions,
		turnOrderOption,
		turnOrderRows,
		turnStyleOptions,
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

	const composition = $derived(
		chosenComposition !== null && compositions.includes(chosenComposition)
			? chosenComposition
			: (compositions[0] ?? null),
	);
	const styleOptions = $derived(
		composition === null ? [] : turnStyleOptions(cells, composition),
	);
	const turnStyle = $derived(
		styleOptions.some((o) => o.value === chosenStyle) ? chosenStyle : null,
	);

	const rows = $derived(
		composition === null
			? []
			: turnOrderRows(cells, { composition, turnStyle }),
	);

	// Sized for every position whatever the selection holds, so switching
	// from a duel's two rows to an FFA's three doesn't resize the panel under
	// the pointer: barChartHeight's rows and margins, plus the in-chart
	// title's 24px and the legend's 12px under the axis.
	const HEIGHT = `calc(${barChartHeight(TURN_ORDER_POSITIONS.length)} + 36px)`;
</script>

{#if composition === null}
	<p class="p-8 text-center italic text-tan opacity-60">
		No games with a winner and a recorded turn order.
	</p>
{:else}
	<Toolbar.Root
		class="{STICKY_TOOLBAR_CLASS} mb-4 flex-wrap gap-3 {toolbarFlush
			? '-ml-4'
			: ''}"
	>
		<span class="flex items-center gap-2">
			<span class="text-xs text-tan">Turn style</span>
			<Select
				value={turnStyle ?? ALL_TURN_STYLES}
				onChange={(v) => (chosenStyle = v === ALL_TURN_STYLES ? null : v)}
				options={styleOptions}
				ariaLabel="Turn style"
				borderless
				toggleSize
			/>
		</span>

		{#if compositions.length > 1}
			<!-- Not SegmentedChips: a group in a toolbar rather than a control of
			     its own, so it reads TOGGLE_ITEM_CLASS directly. -->
			<Toolbar.Group
				type="single"
				value={composition}
				onValueChange={(v: string) => {
					if (v) chosenComposition = v as TurnOrderComposition;
				}}
				class="flex overflow-hidden rounded"
				aria-label="Game mode"
			>
				{#each compositions as c, i (c)}
					<Toolbar.GroupItem
						value={c}
						class="{i === 0 ? 'rounded-l' : ''} {i === compositions.length - 1
							? 'rounded-r'
							: ''} {TOGGLE_ITEM_CLASS}"
					>
						{compositionLabel(c)}
					</Toolbar.GroupItem>
				{/each}
			</Toolbar.Group>
		{/if}
	</Toolbar.Root>

	{#if rows.length > 0}
		<ChartContainer
			option={turnOrderOption(rows, composition, countLabel)}
			height={HEIGHT}
			title={TURN_ORDER_TITLE}
		/>
	{:else}
		<p class="p-8 text-center italic text-tan opacity-60">
			No games with a winner match this selection.
		</p>
	{/if}
{/if}
