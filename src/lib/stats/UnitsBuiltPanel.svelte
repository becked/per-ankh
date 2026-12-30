<script lang="ts">
	// How often players build each common military unit once they have its tech.
	import SpriteIcon from "$lib/game-detail/SpriteIcon.svelte";
	import {
		formatInteger,
		formatPercent,
		unitName,
	} from "$lib/utils/formatting";
	import PercentAxis, { PLOT_CELL_CLASS } from "./PercentAxis.svelte";
	import { UNITS_BUILT_MIN_GAMES, unitsBuiltRows } from "./charts/units-built";
	import type { ChartBundleCore } from "./types";

	let { bundle }: { bundle: ChartBundleCore } = $props();

	const units = $derived(unitsBuiltRows(bundle));

	// Every row uses the same columns so the bars line up. On a phone the bar goes
	// on a second line.
	const ROW_CLASS =
		"grid grid-cols-[minmax(0,1fr)_4.5rem_4.5rem] items-center gap-x-2 md:grid-cols-[10rem_minmax(0,1fr)_5rem_5rem] md:gap-x-4";
	// The right margin leaves room for the number after the longest bar.
	const PLOT_CLASS = "relative ml-3 mr-12";
</script>

<section class="mb-6 rounded-lg bg-surface-raised p-3 text-sm text-tan md:p-5">
	<h2 class="mb-3 text-base font-bold">Units built</h2>
	{#if units.rows.length === 0}
		<p class="p-8 text-center italic text-brown">
			Not enough unit data. A unit is listed once players have had its tech in {UNITS_BUILT_MIN_GAMES}
			games.
		</p>
	{:else}
		<div
			role="table"
			aria-label="How often each unit is built"
			class="tabular-nums"
		>
			<div
				role="row"
				class="{ROW_CLASS} text-xs font-bold text-bright md:text-sm"
			>
				<span role="columnheader"><span class="sr-only">Unit</span></span>
				<span role="columnheader" class="{PLOT_CELL_CLASS} text-center"
					>Built it, of players with the tech</span
				>
				<span role="columnheader" class="text-right">Had tech</span>
				<span role="columnheader" class="text-right">Average</span>
			</div>
			<PercentAxis rowClass={ROW_CLASS} plotClass={PLOT_CLASS} />
			{#each units.rows as row (row.unit_type)}
				<div role="row" class="{ROW_CLASS} pt-1.5 md:pt-0">
					<div
						role="rowheader"
						class="flex min-w-0 items-center gap-2 md:justify-end"
					>
						<span class="flex h-7 w-7 flex-none items-center">
							<SpriteIcon category="units" value={row.unit_type} size={28} />
						</span>
						<span
							class="min-w-0 leading-tight text-bright md:-order-1 md:text-right"
							>{unitName(row.unit_type)}</span
						>
					</div>
					<div role="cell" class={PLOT_CELL_CLASS}>
						<div class="{PLOT_CLASS} h-7">
							<span
								class="absolute left-0 top-1/2 h-3 -translate-y-1/2 bg-orange/70"
								style="width: {row.share * 100}%;"
							></span>
							<span
								class="absolute top-1/2 -translate-y-1/2 pl-1.5 font-bold text-bright"
								style="left: {row.share * 100}%;"
								>{formatPercent(row.share)}</span
							>
						</div>
					</div>
					<span role="cell" class="text-right">{formatInteger(row.games)}</span>
					<span role="cell" class="text-right"
						>{row.average === null ? "" : row.average.toFixed(1)}</span
					>
				</div>
			{/each}
		</div>
		<p class="mt-3 text-xs">
			Had tech is how many games a player had the unit's tech in, and a game
			counts twice when both players did. Average is how many they built in the
			games where they built any. Mounted units also need a horse, camel or
			elephant resource, so some players with the tech couldn't build them. The
			Militia and units that only one nation can build are not listed.
			{#if units.below.length > 0}
				Players had the tech in fewer than {UNITS_BUILT_MIN_GAMES} games for {units.below.join(
					", ",
				)}.
			{/if}
		</p>
	{/if}
</section>
