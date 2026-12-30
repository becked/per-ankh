<script lang="ts">
	// Units category: which promotion each unit type takes first. The "All units"
	// view lists every unit type's most and least taken promotions, and the "One
	// unit" view charts all of one type's. Laid out like TechPicksPanel.
	import SpriteIcon from "$lib/game-detail/SpriteIcon.svelte";
	import SegmentedSwitch from "$lib/ui/SegmentedSwitch.svelte";
	import Select from "$lib/ui/Select.svelte";
	import {
		formatInteger,
		formatPercent,
		unitName,
	} from "$lib/utils/formatting";
	import ChartAxis, { PLOT_CELL_CLASS } from "./ChartAxis.svelte";
	import RangeWhisker from "./RangeWhisker.svelte";
	import {
		formatTimes,
		PICK_GROUPS,
		PROMOTION_PICK_MIN_UNITS,
		promotionEffect,
		promotionName,
		promotionPickUnits,
		type PickGroup,
		type PromotionPickRow,
	} from "./charts/promotion-picks";
	import type { ChartBundleCore } from "./types";

	let { bundle }: { bundle: ChartBundleCore } = $props();

	type View = "all" | "one";
	const VIEWS: Array<{ key: View; label: string }> = [
		{ key: "all", label: "All units" },
		{ key: "one", label: "One unit" },
	];
	let view = $state<View>("all");

	const units = $derived(promotionPickUnits(bundle));
	// The most common unit type until the user picks one, or if a scope change
	// drops the chosen one.
	let chosen = $state<string | null>(null);
	const unit = $derived(units.find((u) => u.unit_type === chosen) ?? units[0]);

	// How many promotions the All units view lists for each unit type.
	const MOST_LISTED = 4;
	const LEAST_LISTED = 3;

	const GROUP_FILL: Record<PickGroup, string> = {
		"Far above average": "bg-orange",
		"Above average": "bg-orange/70",
		"About average": "bg-tan/60",
		"Below average": "bg-tan/30",
	};

	const ALL_ROW_CLASS =
		"grid gap-x-4 gap-y-1.5 lg:grid-cols-[9rem_minmax(0,1fr)_11rem]";
	// Every chart row uses the same columns so the bars line up. On a phone the
	// bar goes on a second line.
	const ROW_CLASS =
		"grid grid-cols-[minmax(0,1fr)_3.25rem_3.25rem] items-center gap-x-2 md:grid-cols-[10rem_minmax(0,1fr)_4rem_4rem] md:gap-x-4";
	// The right margin leaves room for the number after the longest bar.
	const PLOT_CLASS = "relative ml-3 mr-10";

	const axisMax = $derived(
		Math.ceil(Math.max(4, ...(unit?.rows ?? []).map((r) => r.high ?? r.times))),
	);
	// At most seven labels, so that they fit on a phone.
	const tickStep = $derived(Math.ceil(axisMax / 6));
	const ticks = $derived(
		Array.from({ length: Math.floor(axisMax / tickStep) + 1 }, (_, i) => ({
			at: (i * tickStep) / axisMax,
			label: `${i * tickStep}×`,
		})),
	);
	const at = (times: number) => `${(times / axisMax) * 100}%`;
</script>

{#snippet promotionIcon(promotion: string)}
	{@const effect = promotionEffect(promotion)}
	<span class="flex h-6 w-6 flex-none items-center">
		{#if effect}
			<SpriteIcon category="effect-units" value={effect.icon} />
		{/if}
	</span>
{/snippet}

{#snippet allUnits()}
	<div role="table" aria-label="First promotions by unit type">
		<div
			role="row"
			class="{ALL_ROW_CLASS} hidden pb-2 font-bold text-bright lg:grid"
		>
			<span role="columnheader">Unit</span>
			<span role="columnheader">Taken most</span>
			<span role="columnheader">Taken least</span>
		</div>
		{#each units as u (u.unit_type)}
			<div role="row" class="{ALL_ROW_CLASS} border-t border-input py-2.5">
				<div role="rowheader" class="flex items-center gap-2 lg:items-start">
					<span class="flex h-8 w-8 flex-none items-center">
						<SpriteIcon category="units" value={u.unit_type} size={32} />
					</span>
					<span class="leading-tight">
						<span class="block font-bold text-bright"
							>{unitName(u.unit_type)}</span
						>
						<span class="text-xs">{formatInteger(u.units)} units</span>
					</span>
				</div>
				<div role="cell">
					<ul class="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
						{#each u.rows.slice(0, MOST_LISTED) as row (row.promotion)}
							<li
								class="flex items-center gap-1.5 rounded border border-input bg-surface py-1 pl-1 pr-1.5 text-xs md:text-sm"
							>
								{@render promotionIcon(row.promotion)}
								<span class="min-w-0 leading-tight text-bright"
									>{promotionName(row.promotion)}</span
								>
								<span class="ml-auto tabular-nums"
									>{formatTimes(row.times)}</span
								>
							</li>
						{/each}
					</ul>
				</div>
				<div role="cell" class="text-xs leading-relaxed">
					<span class="font-bold lg:hidden">Taken least:</span>
					{u.rows
						.slice(-LEAST_LISTED)
						.reverse()
						.map((r) => promotionName(r.promotion))
						.join(", ")}
				</div>
			</div>
		{/each}
	</div>
{/snippet}

{#snippet bar(row: PromotionPickRow)}
	<div class="{PLOT_CLASS} h-7">
		<span
			class="absolute inset-y-0 border-l border-dashed border-tan/50"
			style="left: {at(1)};"
		></span>
		<span
			class="absolute left-0 top-1/2 h-3 -translate-y-1/2 {GROUP_FILL[
				row.group
			]}"
			style="width: {at(row.times)};"
		></span>
		{#if row.low !== null && row.high !== null}
			<RangeWhisker low={row.low / axisMax} high={row.high / axisMax} />
		{/if}
		<span
			class="absolute top-1/2 -translate-y-1/2 pl-1.5 font-bold text-bright"
			style="left: {at(row.high ?? row.times)};"
			>{formatTimes(row.times)}{#if row.low !== null && row.high !== null}<span
					class="sr-only"
					>, 95% range {formatTimes(row.low)} to {formatTimes(row.high)}</span
				>{/if}</span
		>
	</div>
{/snippet}

{#snippet oneUnit()}
	<div
		role="table"
		aria-label="How often a {unitName(unit.unit_type)} takes each promotion"
		class="tabular-nums"
	>
		<div
			role="row"
			class="{ROW_CLASS} text-xs font-bold text-bright md:text-sm"
		>
			<span role="columnheader"><span class="sr-only">Promotion</span></span>
			<span role="columnheader" class="{PLOT_CELL_CLASS} text-center"
				>Compared with a random pick</span
			>
			<span role="columnheader" class="text-right">Units</span>
			<span role="columnheader" class="text-right">Share</span>
		</div>
		<ChartAxis rowClass={ROW_CLASS} plotClass={PLOT_CLASS} {ticks} />

		{#each PICK_GROUPS as { label } (label)}
			{@const listed = unit.rows.filter((r) => r.group === label)}
			{#if listed.length > 0}
				<div role="row" class="mt-2 border-t border-input pb-1 pt-3">
					<span role="rowheader" aria-colspan={4} class="font-bold text-bright"
						>{label}</span
					>
				</div>
				{#each listed as row (row.promotion)}
					<div role="row" class="{ROW_CLASS} pt-1.5 md:pt-0">
						<div
							role="rowheader"
							class="flex min-w-0 items-center gap-2 md:justify-end"
						>
							{@render promotionIcon(row.promotion)}
							<span
								class="min-w-0 leading-tight text-bright md:-order-1 md:text-right"
								>{promotionName(row.promotion)}</span
							>
						</div>
						<div role="cell" class={PLOT_CELL_CLASS}>{@render bar(row)}</div>
						<span role="cell" class="text-right text-bright"
							>{formatInteger(row.units)}</span
						>
						<span role="cell" class="text-right text-bright"
							>{formatPercent(row.units / unit.units)}</span
						>
					</div>
				{/each}
			{/if}
		{/each}
		<div class="mt-2">
			<ChartAxis rowClass={ROW_CLASS} plotClass={PLOT_CLASS} {ticks} />
		</div>
	</div>
{/snippet}

{#if units.length === 0}
	<p class="p-8 text-center italic text-brown">
		Not enough promotion data. A unit type is listed once {PROMOTION_PICK_MIN_UNITS}
		of its units have been counted. Units from Assyrian cities are not counted, because
		they start with Focus I.
	</p>
{:else}
	<section
		class="mb-6 rounded-lg bg-surface-raised p-3 text-sm text-tan md:p-5"
	>
		<div
			class="mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-2"
		>
			<h2 class="text-base font-bold">First promotions</h2>
			<div class="flex flex-wrap items-center gap-2">
				{#if view === "one"}
					<!-- No option is the Select's placeholder, so null never arrives. -->
					<Select
						value={unit.unit_type}
						onChange={(v) => {
							if (v !== null) chosen = v;
						}}
						options={units.map((u) => ({
							value: u.unit_type,
							label: unitName(u.unit_type),
						}))}
						ariaLabel="Unit"
						toggleSize
					/>
				{/if}
				<SegmentedSwitch
					items={VIEWS}
					value={view}
					onChange={(key) => (view = key)}
					ariaLabel="First promotions view"
					class="w-fit"
				/>
			</div>
		</div>
		{#if view === "all"}
			{@render allUnits()}
		{:else}
			{@render oneUnit()}
		{/if}
		<p class="mt-3 text-xs">
			1.0× means players took a promotion first as often as they would by
			picking at random from the four a new unit is offered. Combat, Strike,
			Guard and Focus are offered more often than the others, and the number
			allows for that.
			{#if view === "one"}
				The dashed line is 1.0×, and the thin line is the 95% range. Share is
				the percentage of the counted units that took that promotion first.
			{/if}
			Only units still on the map at the end of the game are counted. A unit must
			have gained a level, because that is what lets the player pick a promotion.
			It must also have exactly one promotion, because the save doesn't say which
			came first. A few of these got their promotion at random from the Holy War law.
			Units that got one of these promotions free when they were trained are not counted,
			because they can't pick it. Assyrian cities give every unit Focus I, so their
			units are not counted. An upgraded unit counts as the type it became. A unit
			type needs at least {PROMOTION_PICK_MIN_UNITS}
			units to be listed.
		</p>
	</section>
{/if}
