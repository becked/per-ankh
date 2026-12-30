<script lang="ts">
	// Units category: how often each class of unit has each promotion, one table
	// per class.
	import SpriteIcon from "$lib/game-detail/SpriteIcon.svelte";
	import ChevronMark from "$lib/ui/ChevronMark.svelte";
	import { formatInteger } from "$lib/utils/formatting";
	import {
		PROMOTION_PICK_MIN_GAMES,
		promotionEffect,
		promotionName,
		promotionPickClasses,
		type PromotionPickClass,
	} from "./charts/promotion-picks";
	import type { ChartBundleCore } from "./types";

	let { bundle }: { bundle: ChartBundleCore } = $props();

	const picks = $derived(promotionPickClasses(bundle));
	const missing = $derived(
		new Intl.ListFormat("en", { type: "disjunction" }).format(
			picks.missing.map((c) => c.toLowerCase()),
		),
	);

	// How many promotions each class lists until the user asks for the rest.
	const SHORT_LIST = 8;
	let showAll = $state(false);
	const canExpand = $derived(
		picks.classes.some((c) => c.rows.length > SHORT_LIST),
	);

	const ROW_CLASS =
		"grid grid-cols-[7.25rem_minmax(0,1fr)_2.5rem_3rem] items-center gap-x-1.5 md:gap-x-2 md:grid-cols-[9.5rem_minmax(0,1fr)_3rem_3.5rem]";
</script>

{#snippet classTable(c: PromotionPickClass)}
	{@const most = c.rows[0].units}
	<div>
		<h3 class="mb-1 font-bold text-bright">{c.unit_class}</h3>
		<div
			role="table"
			aria-label="{c.unit_class} promotions"
			class="tabular-nums"
		>
			<div role="row" class="{ROW_CLASS} pb-1 text-xs">
				<span role="columnheader"><span class="sr-only">Promotion</span></span>
				<span role="columnheader">Units</span>
				<span role="columnheader" class="text-right">Games</span>
				<span role="columnheader" class="text-right">Average</span>
			</div>
			{#each showAll ? c.rows : c.rows.slice(0, SHORT_LIST) as row (row.promotion)}
				{@const effect = promotionEffect(row.promotion)}
				<div role="row" class="{ROW_CLASS} border-t border-input py-0.5">
					<div
						role="rowheader"
						class="flex min-w-0 items-center gap-1 md:gap-2"
					>
						<span class="flex h-6 w-6 flex-none items-center">
							{#if effect}
								<SpriteIcon category="effect-units" value={effect.icon} />
							{/if}
						</span>
						<span class="min-w-0 leading-tight text-bright"
							>{promotionName(row.promotion)}</span
						>
					</div>
					<div role="cell" class="relative mr-9 h-6">
						<span
							class="absolute left-0 top-1/2 h-3 -translate-y-1/2 bg-orange/70"
							style="width: {(row.units / most) * 100}%;"
						></span>
						<span
							class="absolute top-1/2 -translate-y-1/2 pl-1.5 font-bold text-bright"
							style="left: {(row.units / most) * 100}%;"
							>{formatInteger(row.units)}</span
						>
					</div>
					<span role="cell" class="text-right">{formatInteger(row.games)}</span>
					<span role="cell" class="text-right">{row.average.toFixed(1)}</span>
				</div>
			{/each}
		</div>
		{#if c.below.length > 0 && (showAll || c.rows.length <= SHORT_LIST)}
			<p class="mt-1.5 text-xs">
				In fewer than {PROMOTION_PICK_MIN_GAMES} games: {c.below
					.map(promotionName)
					.join(", ")}.
			</p>
		{/if}
	</div>
{/snippet}

<section class="mb-6 rounded-lg bg-surface-raised p-3 text-sm text-tan md:p-5">
	<div class="mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
		<h2 class="text-base font-bold">Promotions</h2>
		{#if canExpand}
			<button
				type="button"
				class="flex items-center gap-1 text-xs text-orange hover:underline"
				aria-expanded={showAll}
				onclick={() => (showAll = !showAll)}
				><ChevronMark open={showAll} class="h-3 w-3 shrink-0" />{showAll
					? "Show fewer"
					: "Show all promotions"}</button
			>
		{/if}
	</div>
	{#if picks.classes.length === 0}
		<p class="p-8 text-center italic text-brown">
			Not enough promotion data. A class of unit is listed once enough of its
			promotions have been taken in {PROMOTION_PICK_MIN_GAMES} games.
		</p>
	{:else}
		<div class="grid gap-x-10 gap-y-6 lg:grid-cols-2">
			{#each picks.classes as c (c.unit_class)}
				{@render classTable(c)}
			{/each}
		</div>
		<p class="mt-4 text-xs">
			{#if picks.missing.length > 0}
				There is not enough data for {missing} units.
			{/if}
			Units is how many units had the promotion. Games is how many games a player
			had such a unit in, and a game counts twice when both players did. Average is
			how many units had it in each of those games. Only units still on the map at
			the end of the game are counted, because the save doesn't list the promotions
			of units that died. A unit with Combat I, II and III counts only for Combat
			III, and other promotions that build on each other work the same way. Combat,
			Strike, Guard and Focus are offered more often than the others. Effects a city
			gives its units for free, such as Focus I in Assyria, are not counted.
		</p>
	{/if}
</section>
