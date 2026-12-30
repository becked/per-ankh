<script lang="ts">
	// How often each tech and bonus card is taken when it is in a player's hand.
	// Laid out like WondersStatsPanel: an Order view of labeled groups, and an
	// HTML chart whose rows wrap onto two lines on a phone.
	import SpriteIcon from "$lib/game-detail/SpriteIcon.svelte";
	import SegmentedSwitch from "$lib/ui/SegmentedSwitch.svelte";
	import { formatInteger, formatPercent } from "$lib/utils/formatting";
	import { bonusCardTech, techName } from "$lib/utils/game-names";
	import {
		AVERAGE_PICK_RATE,
		PICK_LEVELS,
		TECH_PICK_MIN_OFFERS,
		techPickRows,
		type PickLevel,
		type TechPickRow,
	} from "./charts/tech-picks";
	import type { ChartBundleCore } from "./types";

	let { bundle }: { bundle: ChartBundleCore } = $props();

	type View = "order" | "chart";
	const VIEWS: Array<{ key: View; label: string }> = [
		{ key: "order", label: "Order" },
		{ key: "chart", label: "Chart" },
	];
	let view = $state<View>("order");

	type Kind = "techs" | "bonusCards";
	const KINDS: Array<{ key: Kind; label: string }> = [
		{ key: "techs", label: "Techs" },
		{ key: "bonusCards", label: "Bonus cards" },
	];

	const rows = $derived(techPickRows(bundle));
	// The kinds with a card to list.
	const kinds = $derived(KINDS.filter((k) => rows[k.key].length > 0));
	let chosen = $state<Kind>("techs");
	// The kind the chart shows, and the one the Order view shows below lg, where
	// there is no room for both.
	const kind = $derived<Kind>(
		kinds.some((k) => k.key === chosen) ? chosen : (kinds[0]?.key ?? "techs"),
	);

	const LEVEL_FILL: Record<PickLevel, string> = {
		"Usually taken": "bg-orange",
		"Often taken": "bg-orange/70",
		"Sometimes taken": "bg-tan/60",
		"Rarely taken": "bg-tan/30",
	};
	const levelLabelClass = (level: PickLevel) =>
		`${LEVEL_FILL[level]} ${level === "Rarely taken" ? "text-bright" : "text-black"}`;

	const AXIS_TICKS = [0, 0.25, 0.5, 0.75, 1];

	// Every row uses the same columns so the bars line up. On a phone the bar goes
	// on a second line.
	const ROW_CLASS =
		"grid grid-cols-[minmax(0,1fr)_3.25rem_3.25rem] items-center gap-x-2 md:grid-cols-[13rem_minmax(0,1fr)_5rem_6rem] md:gap-x-4";
	const PLOT_CELL_CLASS = "order-last col-span-3 md:order-none md:col-span-1";
	// The right margin leaves room for the number when a bar is near 100%.
	const PLOT_CLASS = "relative ml-3 mr-10";
</script>

{#snippet card(row: TechPickRow, right = false)}
	{@const parent = bonusCardTech(row.tech)}
	<span class="flex h-6 w-6 flex-none items-center">
		<SpriteIcon category="techs" value={row.tech} />
	</span>
	<span
		class="min-w-0 leading-tight text-bright {right
			? 'md:-order-1 md:text-right'
			: ''}"
		>{techName(row.tech)}{#if parent}<span class="block text-xs text-tan"
				>{techName(parent)}</span
			>{/if}</span
	>
{/snippet}

{#snippet orderList()}
	<!-- One row per level. Each cell's cards wrap onto as many columns as fit. -->
	<div
		class="grid {kinds.length > 1
			? 'lg:grid-cols-[5.5rem_minmax(0,1.55fr)_minmax(0,1fr)]'
			: 'lg:grid-cols-[5.5rem_minmax(0,1fr)]'}"
	>
		<div class="hidden lg:contents">
			<span></span>
			{#each kinds as k (k.key)}
				<h3 class="px-3 pb-2 font-bold text-bright">{k.label}</h3>
			{/each}
		</div>
		{#each PICK_LEVELS as { label } (label)}
			{@const empty = !rows[kind].some((r) => r.level === label)}
			<div
				class="mt-3 w-fit rounded px-2 py-0.5 lg:mt-0 lg:flex lg:w-auto lg:items-center lg:justify-center lg:rounded-none lg:border-t lg:border-surface-raised lg:px-1 lg:py-2 lg:text-center {levelLabelClass(
					label,
				)} {empty ? 'hidden' : ''}"
			>
				<h4 class="text-xs font-bold leading-tight">{label}</h4>
			</div>
			{#each kinds as k (k.key)}
				{@const listed = rows[k.key].filter((r) => r.level === label)}
				<div
					class="pt-1.5 lg:border-t lg:border-input lg:px-3 lg:py-2 {k.key ===
						kind && listed.length > 0
						? ''
						: 'hidden lg:block'}"
				>
					{#if listed.length > 0}
						<ul
							aria-label="{k.label}, {label.toLowerCase()}"
							class="grid grid-cols-[repeat(auto-fill,minmax(min(100%,9.5rem),1fr))] gap-1.5 md:grid-cols-[repeat(auto-fill,minmax(11rem,1fr))]"
						>
							{#each listed as row (row.tech)}
								<li
									class="flex items-center gap-2 rounded border border-input bg-surface py-1 pl-1 pr-2"
								>
									{@render card(row)}
									<span class="ml-auto tabular-nums"
										>{formatPercent(row.rate)}</span
									>
								</li>
							{/each}
						</ul>
					{/if}
				</div>
			{/each}
		{/each}
	</div>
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

{#snippet bar(row: TechPickRow)}
	<div class="{PLOT_CLASS} h-7">
		<span
			class="absolute inset-y-0 border-l border-dashed border-tan/50"
			style="left: {AVERAGE_PICK_RATE * 100}%;"
		></span>
		<span
			class="absolute left-0 top-1/2 h-3 -translate-y-1/2 {LEVEL_FILL[
				row.level
			]}"
			style="width: {row.rate * 100}%;"
		></span>
		{#if row.low !== null && row.high !== null}
			<span
				class="absolute top-1/2 flex h-2 -translate-y-1/2 items-center border-x border-bright/80"
				style="left: {row.low * 100}%; width: {(row.high - row.low) * 100}%;"
			>
				<span class="h-px w-full bg-bright/80"></span>
			</span>
		{/if}
		<span
			class="absolute top-1/2 -translate-y-1/2 pl-1.5 font-bold text-bright"
			style="left: {(row.high ?? row.rate) * 100}%;"
			>{formatPercent(row.rate)}<span class="sr-only"
				>, 95% range {formatPercent(row.low)} to {formatPercent(row.high)}</span
			></span
		>
	</div>
{/snippet}

{#snippet chart()}
	<div
		role="table"
		aria-label="How often each {kind === 'techs'
			? 'tech'
			: 'bonus card'} is taken"
		class="tabular-nums"
	>
		<div
			role="row"
			class="{ROW_CLASS} text-xs font-bold text-bright md:text-sm"
		>
			<span role="columnheader"
				><span class="sr-only">{kind === "techs" ? "Tech" : "Bonus card"}</span
				></span
			>
			<span role="columnheader" class="{PLOT_CELL_CLASS} text-center"
				>Taken when offered</span
			>
			<span role="columnheader" class="text-right"
				>{kind === "techs" ? "Ever taken" : "Offers"}</span
			>
			<span role="columnheader" class="text-right">Turn finished</span>
		</div>
		{@render axis()}

		{#each PICK_LEVELS as { label } (label)}
			{@const listed = rows[kind].filter((r) => r.level === label)}
			{#if listed.length > 0}
				<div role="row" class="mt-2 border-t border-input pb-1 pt-3">
					<span role="rowheader" aria-colspan={4} class="font-bold text-bright"
						>{label}</span
					>
				</div>
				{#each listed as row (row.tech)}
					<div role="row" class="{ROW_CLASS} pt-1.5 md:pt-0">
						<div
							role="rowheader"
							class="flex min-w-0 items-center gap-2 md:justify-end"
						>
							{@render card(row, true)}
						</div>
						<div role="cell" class={PLOT_CELL_CLASS}>{@render bar(row)}</div>
						<span role="cell" class="text-right text-bright"
							>{kind === "techs"
								? formatPercent(row.seats_taken / row.seats)
								: formatInteger(row.drawn)}</span
						>
						<span role="cell" class="text-right text-bright"
							>{row.median_turn === null
								? formatInteger(null)
								: `T${Math.round(row.median_turn)}`}</span
						>
					</div>
				{/each}
			{/if}
		{/each}
		<div class="mt-2">{@render axis()}</div>
	</div>
{/snippet}

{#if kinds.length > 0}
	<section
		class="mb-6 rounded-lg bg-surface-raised p-3 text-sm text-tan md:p-5"
	>
		<div
			class="mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-2"
		>
			<h2 class="text-base font-bold">Tech picks</h2>
			<div class="flex flex-wrap items-center gap-2">
				{#if kinds.length > 1}
					<SegmentedSwitch
						items={kinds}
						value={kind}
						onChange={(key) => (chosen = key)}
						ariaLabel="Cards shown"
						class="w-fit {view === 'order' ? 'lg:hidden' : ''}"
					/>
				{/if}
				<SegmentedSwitch
					items={VIEWS}
					value={view}
					onChange={(key) => (view = key)}
					ariaLabel="Tech picks view"
					class="w-fit"
				/>
			</div>
		</div>
		{#if view === "order"}
			{@render orderList()}
			<p class="mt-3 text-xs">
				The percentage is how often a card was taken when it was in a player's
				hand. Most hands have four cards, so {formatPercent(AVERAGE_PICK_RATE)} is
				average. A tech that is passed over can be offered again, and a bonus card
				is offered only once a game. A card needs at least {TECH_PICK_MIN_OFFERS}
				offers to be listed. "Usually taken" means {PICK_LEVELS[0].min}% or
				more, "Often taken" {PICK_LEVELS[1].min}% or more, "Sometimes taken"
				{PICK_LEVELS[2].min}% or more and "Rarely taken" less than {PICK_LEVELS[2]
					.min}%.
			</p>
		{:else}
			{@render chart()}
			<p class="mt-3 text-xs">
				Taken when offered is how often a card was taken when it was in a
				player's hand. The dashed line is the average, {formatPercent(
					AVERAGE_PICK_RATE,
				)}. The thin line is the 95% range.
				{#if kind === "techs"}
					Ever taken is how many of the players who were offered the tech took
					it at some point in that game.
				{/if}
				Turn finished is the median for players who took the card, so it leaves out
				techs they got free. A card needs at least {TECH_PICK_MIN_OFFERS}
				offers to be listed.
			</p>
		{/if}
	</section>
{/if}
