<script lang="ts">
	// Wonders category. The Order view ranks wonders by how often each is built
	// before another of its culture level. The chart shows that rate with the
	// build turn and the builders' win rate.
	//
	// The chart is HTML so that each row can wrap onto two lines on a phone.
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
		BUILD_ORDERS,
		WONDER_MIN_GAMES,
		wonderBuildOrder,
		wonderGroups,
		type BuildOrder,
		type WonderGroup,
		type WonderRow,
	} from "./charts/wonders";
	import type { ChartBundleCore } from "./types";

	let { bundle }: { bundle: ChartBundleCore } = $props();

	type View = "order" | "chart";
	const VIEWS: Array<{ key: View; label: string }> = [
		{ key: "order", label: "Order" },
		{ key: "chart", label: "Chart" },
	];

	const groups = $derived(wonderGroups(bundle.wonderStats));

	// The rows of the Order view. The null row is for wonders with too few games to
	// rank, and is only added when there are some.
	const orders = $derived<Array<BuildOrder | null>>(
		bundle.wonderStats.some((r) => wonderBuildOrder(r) === null)
			? [...BUILD_ORDERS, null]
			: [...BUILD_ORDERS],
	);

	// With nothing to rank, the panel shows only the chart, which still has build
	// turns and win counts.
	const hasRanked = $derived(
		bundle.wonderStats.some((r) => wonderBuildOrder(r) !== null),
	);
	let chosen = $state<View>("order");
	const view = $derived<View>(hasRanked ? chosen : "chart");

	const AXIS_TICKS = [0, 0.25, 0.5, 0.75, 1];

	const ORDER_FILL: Record<BuildOrder, string> = {
		"Usually first": "bg-orange text-black",
		"Often first": "bg-orange/70 text-black",
		"No clear order": "bg-tan/60 text-black",
		"Often later": "bg-tan/30 text-bright",
		"Usually later": "bg-tan/15 text-bright",
	};

	// Every row uses the same columns so the bars line up. On a phone the bar goes
	// on a second line.
	const ROW_CLASS =
		"grid grid-cols-[minmax(0,1fr)_2.5rem_3.25rem] items-center gap-x-2 md:grid-cols-[13rem_minmax(0,1fr)_4.5rem_5.5rem] md:gap-x-4";
	const PLOT_CELL_CLASS = "order-last col-span-3 md:order-none md:col-span-1";
	// The side margins leave room for the number when a bar reaches 0% or 100%.
	const PLOT_CLASS = "relative mx-10";

	function groupLabel(group: WonderGroup): string {
		return group.level
			? `${formatEnum(group.level, "CULTURE_")} Culture`
			: "Other wonders";
	}

	// The popover for a chart row.
	function details(row: WonderRow): Array<[string, string]> {
		const lines: Array<[string, string]> = [
			[
				"Games built",
				row.eligible === null
					? formatInteger(row.built)
					: `${formatInteger(row.built)} of ${formatInteger(row.eligible)} where it was available and a player reached its level`,
			],
		];
		const order = wonderBuildOrder(row);
		if (order) lines.push(["Build order", order]);
		if (row.built < WONDER_MIN_GAMES) return lines;
		if (row.p25_turn !== null && row.p75_turn !== null)
			lines.push([
				"Turn built",
				`T${Math.round(row.p25_turn)} to T${Math.round(row.p75_turn)} for the middle half of builds`,
			]);
		if (row.win_low !== null && row.win_high !== null)
			lines.push([
				"Builder won",
				`${formatPercent(row.win_low)} to ${formatPercent(row.win_high)} (95% range)`,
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

{#snippet orderList()}
	<!-- One list per culture level. From lg the lists are columns of one grid, and
	     subgrid lines up each label's row across them. Below lg each list has its
	     own labels. -->
	<div
		class="grid gap-x-6 gap-y-5 md:grid-cols-2 lg:grid-cols-[4.5rem_repeat(var(--levels),minmax(0,1fr))] lg:grid-rows-[repeat(var(--rows),auto)] lg:gap-0"
		style="--levels: {groups.length}; --rows: {orders.length + 1};"
	>
		<div
			class="hidden lg:row-span-full lg:grid lg:grid-rows-subgrid"
			aria-hidden="true"
		>
			<span></span>
			{#each orders as order (order)}
				<span
					class="flex items-center justify-center border-t border-surface-raised px-1 py-2 text-center text-xs font-bold leading-tight {order
						? ORDER_FILL[order]
						: ''}">{order ?? "Not ranked"}</span
				>
			{/each}
		</div>
		{#each groups as group (group.level)}
			<section class="lg:row-span-full lg:grid lg:grid-rows-subgrid">
				<h3 class="pb-2 font-bold text-bright lg:px-2.5">
					{groupLabel(group)}
				</h3>
				{#each orders as order (order)}
					{@const rows = group.rows.filter(
						(r) => wonderBuildOrder(r) === order,
					)}
					<div
						class="border-t border-input py-2 lg:block lg:px-2.5 {rows.length >
						0
							? ''
							: 'hidden'}"
					>
						{#if rows.length > 0}
							<span
								class="mb-1.5 inline-block rounded text-xs font-bold lg:sr-only {order
									? `px-2 py-0.5 ${ORDER_FILL[order]}`
									: ''}">{order ?? "Not ranked"}</span
							>
							<ul class="flex flex-col gap-1.5">
								{#each rows as row (row.wonder)}
									<li
										class="flex items-center gap-2 rounded border border-input bg-surface py-1 pl-1 pr-2"
									>
										{@render icon(row)}
										<span class="leading-tight text-bright"
											>{improvementDisplayName(row.wonder)}</span
										>
										{#if order}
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
	{@const order = wonderBuildOrder(row)}
	<div class="{PLOT_CLASS} h-7">
		<span
			class="absolute inset-y-0 left-1/2 border-l border-dashed border-tan/50"
		></span>
		{#if order && row.first_rate !== null && row.first_low !== null && row.first_high !== null}
			{@const above = row.first_rate >= 0.5}
			<span
				class="absolute top-1/2 h-3 -translate-y-1/2 {above
					? 'bg-orange'
					: 'bg-tan/60'} {order === 'No clear order' ? 'opacity-50' : ''}"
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
			{#if hasRanked}
				<SegmentedSwitch
					items={VIEWS}
					value={view}
					onChange={(key) => (chosen = key)}
					ariaLabel="Wonder view"
					class="w-fit"
				/>
			{/if}
		</div>
		{#if view === "order"}
			{@render orderList()}
			<p class="mt-3 text-xs">
				The percentage is how often a wonder was built before another wonder of
				its culture level in the same game. A pair is skipped if neither was
				built or both were finished on the same turn. Wonders built by someone
				these stats don't cover, such as the opponent on a player's page, are
				left out. "Usually first" means the whole 95% range is above 70%, "Often
				first" above 50%, "Often later" below 50% and "Usually later" below 30%.
				"No clear order" means the range includes 50%. A wonder needs at least {WONDER_MIN_GAMES}
				games with a comparison to be ranked.
			</p>
		{:else}
			{@render chart()}
			<p class="mt-3 text-xs">
				{#if hasRanked}
					Built first is how often a wonder was built before another wonder of
					its culture level in the same game. A pair is skipped if neither was
					built or both were finished on the same turn. Wonders built by someone
					these stats don't cover, such as the opponent on a player's page, are
					left out. The thin line is the 95% range. Bars are faded when that
					range includes 50%. A wonder needs at least {WONDER_MIN_GAMES} games with
					a comparison to be ranked. Win rates also need at least {WONDER_MIN_GAMES}
					games.
				{:else}
					No wonder here has enough games to rank. Built first and win rates
					need at least {WONDER_MIN_GAMES} games.
				{/if}
			</p>
		{/if}
	</section>
{/if}
