<script lang="ts">
	// Wonders category: per wonder, how often it is built before another of
	// its culture level, when it lands, and how its builders' games ended. Two
	// views of the same rows: a tier list, and a chart with the numbers behind it.
	//
	// HTML rather than an ECharts option: the tier list is a grid of names, and a
	// chart row folds onto two lines on a phone.
	import SpriteIcon from "$lib/game-detail/SpriteIcon.svelte";
	import Popover from "$lib/ui/Popover.svelte";
	import SegmentedSwitch from "$lib/ui/SegmentedSwitch.svelte";
	import {
		formatEnum,
		formatInteger,
		formatPercent,
	} from "$lib/utils/formatting";
	import { improvementDisplayName } from "$lib/utils/game-names";
	import {
		WONDER_MIN_GAMES,
		WONDER_TIERS,
		wonderGroups,
		wonderTier,
		type WonderGroup,
		type WonderRow,
		type WonderTier,
	} from "./charts/wonders";
	import type { ChartBundleCore } from "./types";

	let { bundle }: { bundle: ChartBundleCore } = $props();

	type View = "tiers" | "chart";
	const VIEWS: Array<{ key: View; label: string }> = [
		{ key: "tiers", label: "Tiers" },
		{ key: "chart", label: "Chart" },
	];

	const groups = $derived(wonderGroups(bundle.wonderStats));

	// The rows of the tier list. The last, null, holds the wonders with too few
	// games to rank, and is there only when some are.
	const tiers = $derived<Array<WonderTier | null>>(
		bundle.wonderStats.some((r) => wonderTier(r) === null)
			? [...WONDER_TIERS, null]
			: [...WONDER_TIERS],
	);

	// A small library can have nothing to rank. It gets the chart, which still
	// has turns and win counts to show, and no switch.
	const hasTiers = $derived(
		bundle.wonderStats.some((r) => wonderTier(r) !== null),
	);
	let chosen = $state<View>("tiers");
	const view = $derived<View>(hasTiers ? chosen : "chart");

	const AXIS_TICKS = [0, 0.25, 0.5, 0.75, 1];

	const TIER_FILL: Record<WonderTier, string> = {
		S: "bg-orange text-black",
		A: "bg-orange/70 text-black",
		B: "bg-tan/60 text-black",
		C: "bg-tan/30 text-bright",
		D: "bg-tan/15 text-bright",
	};

	// One track for all rows, so the bars line up down the page. On a phone the
	// name and numbers take a first line and the bar a second.
	const ROW_CLASS =
		"grid grid-cols-[minmax(0,1fr)_2.5rem_3.25rem] items-center gap-x-2 md:grid-cols-[14.5rem_minmax(0,1fr)_4.5rem_5.5rem] md:gap-x-4";
	const PLOT_CELL_CLASS = "order-last col-span-3 md:order-none md:col-span-1";
	// The side margins hold the number at the end of a bar that runs to 0% or 100%.
	const PLOT_CLASS = "relative mx-10";

	function groupLabel(group: WonderGroup): string {
		return group.level
			? `${formatEnum(group.level, "CULTURE_")} Culture`
			: "Other wonders";
	}

	// What the chart leaves off a row, for its popover.
	function details(row: WonderRow): Array<[string, string]> {
		const lines: Array<[string, string]> = [
			[
				"Games built",
				row.eligible === null
					? formatInteger(row.built)
					: `${formatInteger(row.built)} of ${formatInteger(row.eligible)} where it was available and a player reached its level`,
			],
		];
		if (row.built < WONDER_MIN_GAMES) return lines;
		if (row.p25_turn !== null && row.p75_turn !== null)
			lines.push([
				"Turn built",
				`T${Math.round(row.p25_turn)} to T${Math.round(row.p75_turn)} for the middle half`,
			]);
		if (row.win_low !== null && row.win_high !== null)
			lines.push([
				"Builder won",
				`${formatPercent(row.win_low)} to ${formatPercent(row.win_high)}, the 95% range`,
			]);
		return lines;
	}
</script>

{#snippet icon(row: WonderRow)}
	<span class="flex h-6 w-6 flex-none items-center">
		<SpriteIcon category="improvements" value={row.wonder} />
	</span>
{/snippet}

{#snippet axis()}
	<div class="{ROW_CLASS} text-xs" aria-hidden="true">
		<span class="hidden md:block"></span>
		<div class={PLOT_CELL_CLASS}>
			<div class="{PLOT_CLASS} h-5">
				{#each AXIS_TICKS as tick (tick)}
					<span class="absolute -translate-x-1/2" style="left: {tick * 100}%;"
						>{formatPercent(tick)}</span
					>
				{/each}
			</div>
		</div>
	</div>
{/snippet}

{#snippet tierList()}
	<!-- One list per culture level. From lg they're the columns of one grid, and
	     subgrid keeps each tier's row level across them. Below lg each stands
	     alone, with the tier letters beside its own wonders. -->
	<div
		class="grid gap-x-6 gap-y-5 md:grid-cols-2 lg:grid-cols-[2.75rem_repeat(var(--levels),minmax(0,1fr))] lg:grid-rows-[repeat(var(--rows),auto)] lg:gap-0"
		style="--levels: {groups.length}; --rows: {tiers.length + 1};"
	>
		<div
			class="hidden lg:row-span-full lg:grid lg:grid-rows-subgrid"
			aria-hidden="true"
		>
			<span></span>
			{#each tiers as tier (tier)}
				<span
					class="flex items-center justify-center border-t border-surface-raised text-center font-bold {tier
						? `text-lg ${TIER_FILL[tier]}`
						: 'text-[10px] leading-tight'}">{tier ?? "Not ranked"}</span
				>
			{/each}
		</div>
		{#each groups as group (group.level)}
			<section class="lg:row-span-full lg:grid lg:grid-rows-subgrid">
				<h3 class="pb-2 font-bold text-bright lg:px-2.5">
					{groupLabel(group)}
				</h3>
				{#each tiers as tier (tier)}
					{@const rows = group.rows.filter((r) => wonderTier(r) === tier)}
					<div
						class="gap-2 border-t border-input py-2 lg:block lg:px-2.5 {rows.length >
						0
							? 'flex'
							: 'hidden'}"
					>
						{#if rows.length > 0}
							<span
								class="flex w-8 flex-none items-center justify-center rounded text-center font-bold lg:sr-only {tier
									? TIER_FILL[tier]
									: 'text-[10px] leading-tight'}">{tier ?? "Not ranked"}</span
							>
							<ul class="flex min-w-0 flex-1 flex-col gap-1.5">
								{#each rows as row (row.wonder)}
									<li
										class="flex items-center gap-2 rounded border border-input bg-surface py-1 pl-1 pr-2"
									>
										{@render icon(row)}
										<span class="leading-tight text-bright"
											>{improvementDisplayName(row.wonder)}</span
										>
										{#if tier}
											<span class="ml-auto tabular-nums"
												>{formatPercent(row.first_rate)}</span
											>
										{/if}
									</li>
								{/each}
							</ul>
						{/if}
					</div>
				{/each}
			</section>
		{/each}
	</div>
{/snippet}

{#snippet builtFirst(row: WonderRow)}
	{@const tier = wonderTier(row)}
	<div class="{PLOT_CLASS} h-7">
		<span
			class="absolute inset-y-0 left-1/2 border-l border-dashed border-tan/50"
		></span>
		{#if tier && row.first_rate !== null && row.first_low !== null && row.first_high !== null}
			{@const above = row.first_rate >= 0.5}
			<span
				class="absolute top-1/2 h-3 -translate-y-1/2 {above
					? 'bg-orange'
					: 'bg-tan/60'} {tier === 'B' ? 'opacity-50' : ''}"
				style="left: {Math.min(row.first_rate, 0.5) * 100}%; width: {Math.abs(
					row.first_rate - 0.5,
				) * 100}%;"
			></span>
			<span
				class="absolute top-1/2 flex h-2 -translate-y-1/2 items-center border-x border-bright/80"
				style="left: {row.first_low * 100}%; width: {(row.first_high -
					row.first_low) *
					100}%;"
			>
				<span class="h-px w-full bg-bright/80"></span>
			</span>
			<span
				class="absolute top-1/2 -translate-y-1/2 px-1.5 font-bold text-bright"
				style={above
					? `left: ${row.first_high * 100}%;`
					: `right: ${100 - row.first_low * 100}%;`}
				>{formatPercent(row.first_rate)}<span class="sr-only"
					>, 95% range {formatPercent(row.first_low)} to {formatPercent(
						row.first_high,
					)}</span
				></span
			>
		{:else}
			<span class="sr-only">Not ranked</span>
		{/if}
	</div>
{/snippet}

{#snippet chart()}
	<div
		role="table"
		aria-label="Wonder build order and win rate"
		class="tabular-nums"
	>
		<div
			role="row"
			class="{ROW_CLASS} text-xs font-bold text-bright md:text-sm"
		>
			<span role="columnheader"><span class="sr-only">Wonder</span></span>
			<span role="columnheader" class="{PLOT_CELL_CLASS} text-center"
				>Built first</span
			>
			<span role="columnheader" class="text-right">Turn built</span>
			<span role="columnheader" class="text-right">Builder won</span>
		</div>
		{@render axis()}

		{#each groups as group (group.level)}
			<div
				role="row"
				class="mt-2 flex items-end justify-between border-t border-input pb-1 pt-3"
			>
				<span
					role="rowheader"
					aria-colspan={group.winRate === null ? 4 : 3}
					class="font-bold text-bright">{groupLabel(group)}</span
				>
				{#if group.winRate !== null}
					<span role="cell" class="text-xs"
						>Builders won {formatPercent(group.winRate)}</span
					>
				{/if}
			</div>
			{#each group.rows as row (row.wonder)}
				{@const tier = wonderTier(row)}
				<div role="row" class="{ROW_CLASS} pt-1.5 md:pt-0">
					<div
						role="rowheader"
						class="flex min-w-0 items-center gap-2 text-bright md:justify-end"
					>
						{@render icon(row)}
						<Popover
							side="top"
							align="start"
							contentClass="w-max max-w-xs"
							frameClass="border-2 border-surface-raised bg-blue-gray px-3 py-2.5 text-xs shadow-lg"
							ariaLabel={improvementDisplayName(row.wonder)}
						>
							{#snippet trigger({ props })}
								<button
									type="button"
									{...props}
									class="text-left text-xs leading-tight underline decoration-tan/50 decoration-dotted underline-offset-2 hover:text-orange md:-order-1 md:text-right md:text-sm"
									>{improvementDisplayName(row.wonder)}</button
								>
							{/snippet}
							<p class="mb-1 font-bold text-bright">
								{improvementDisplayName(row.wonder)}
							</p>
							<dl class="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-0.5">
								{#each details(row) as [term, value] (term)}
									<dt>{term}</dt>
									<dd class="text-bright">{value}</dd>
								{/each}
							</dl>
						</Popover>
						<span
							class="w-4 flex-none text-center font-bold {tier === 'S' ||
							tier === 'A'
								? 'text-orange'
								: 'text-tan'}"
							>{#if tier}<span class="sr-only">Tier </span>{tier}{/if}</span
						>
					</div>
					<div role="cell" class={PLOT_CELL_CLASS}>
						{@render builtFirst(row)}
					</div>
					<span role="cell" class="text-right text-bright"
						>{row.median_turn === null
							? formatInteger(null)
							: `T${Math.round(row.median_turn)}`}</span
					>
					{#if row.built > 0 && row.built < WONDER_MIN_GAMES}
						<span role="cell" class="text-right text-xs"
							>{row.wins} of {row.built}</span
						>
					{:else}
						<span role="cell" class="text-right text-bright"
							>{formatPercent(row.win_rate)}</span
						>
					{/if}
				</div>
			{/each}
		{/each}
		<div class="mt-2">{@render axis()}</div>
	</div>
{/snippet}

{#snippet tierRule()}
	Tiers come from the 95% range: S is all above 70%, A all above 50%, C all
	below 50% and D all below 30%. B includes 50%. To be ranked, a wonder needs {WONDER_MIN_GAMES}
	games where it can be compared with another of its level.
{/snippet}

{#if groups.length === 0}
	<p class="p-8 text-center italic text-tan opacity-60">
		No wonder data available.
	</p>
{:else}
	<section
		class="mb-6 rounded-lg bg-surface-raised p-3 text-sm text-tan md:p-5"
	>
		<div class="mb-3 flex items-center justify-between gap-3">
			<h2 class="text-base font-bold">Wonder build order</h2>
			{#if hasTiers}
				<SegmentedSwitch
					items={VIEWS}
					value={view}
					onChange={(key) => (chosen = key)}
					ariaLabel="Wonder view"
					class="w-fit"
				/>
			{/if}
		</div>
		{#if view === "tiers"}
			{@render tierList()}
			<p class="mt-3 text-xs">
				How often a wonder is built before another of its culture level,
				counting every pair of wonders in each game. A wonder can rank low
				because players had no tile it can be built on. {@render tierRule()}
			</p>
		{:else}
			{@render chart()}
			<p class="mt-3 text-xs">
				{#if hasTiers}
					Built first is how often a wonder is built before another of its
					culture level, counting every pair of wonders in each game. A wonder
					can rank low because players had no tile it can be built on. The thin
					line is the 95% range, and a faded bar is one whose range includes
					50%. {@render tierRule()}
					Win rates also need {WONDER_MIN_GAMES} games.
				{:else}
					No wonder here has the {WONDER_MIN_GAMES} games that Built first needs.
					Win rates also need {WONDER_MIN_GAMES} games.
				{/if}
			</p>
		{/if}
	</section>
{/if}
