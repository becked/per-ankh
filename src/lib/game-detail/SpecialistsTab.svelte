<script lang="ts">
	import type { ImprovementData } from "$lib/types/ImprovementData";
	import type { FullGameData } from "$lib/parser/types";
	import type { ChartOption } from "$lib/echarts";
	import {
		formatFraction,
		formatPercent,
		nationName,
	} from "$lib/utils/formatting";
	import { CHART_THEME, tooltipHeading } from "$lib/config";
	import SpriteIcon from "./SpriteIcon.svelte";
	import SegmentedChips from "$lib/ui/SegmentedChips.svelte";
	import ChartContainer from "$lib/ChartContainer.svelte";
	import Checkbox from "$lib/ui/Checkbox.svelte";
	import TableFilterColumn from "./TableFilterColumn.svelte";
	import NationFilterSelect from "./NationFilterSelect.svelte";
	import {
		type TableState,
		type DetailPlayer,
		type BuildItem,
		comparisonRowKeys,
		orderPlayersLeadFirst,
		ownedByPlayer,
		toggleSort,
	} from "./helpers";
	import {
		TABLE_FRAME_CLASS,
		TABLE_CLASS,
		TABLE_HEADER_TH_CLASS,
		TABLE_CELL_TD_CLASS,
	} from "$lib/ui/classes";
	import {
		type KindFilter,
		KIND_LABELS,
		specialistInfo,
		classLabel,
		slotCoverage,
		specialistName,
		summarizeForPlayer,
		levelBreakdownForPlayer,
	} from "./specialists";
	import BuildComparison from "./BuildComparison.svelte";
	import { tableAnchor } from "./game-tabs.svelte";
	import { tabBlocks } from "./tab-blocks";
	import { specialistSortKey } from "./science-techs";

	let {
		game,
		players,
		improvementData,
		leadPlayerId = null,
		tableState = $bindable<TableState>({
			search: "",
			sortColumn: "specialist",
			sortDirection: "asc",
			filters: [],
		}),
	}: {
		game: FullGameData;
		players: DetailPlayer[];
		improvementData: ImprovementData;
		// The seat to lead with — resolved by `leadPlayerId` (helpers.ts).
		leadPlayerId?: number | null;
		tableState?: TableState;
	} = $props();

	const blocks = $derived(tabBlocks("specialists", game, players));

	// Table-only options (not persisted across tab switches): urban/rural filter
	// and whether urban classes expand into their three tiers.
	let kindFilter = $state<KindFilter>("all");
	let breakOutByLevel = $state(false);

	const KIND_ITEMS: { key: KindFilter; label: string }[] = [
		{ key: "all", label: "All" },
		{ key: "urban", label: "Urban" },
		{ key: "rural", label: "Rural" },
	];

	// Stacked-bar segment colors: muted brown for rural, a light→dark copper ramp
	// for the three urban tiers (deeper = more developed).
	const SEGMENTS = [
		{ name: "Rural", key: "rural", color: "#5a4d3f" },
		{ name: "Urban Level 1", key: "urban1", color: "#CD853F" },
		{ name: "Urban Level 2", key: "urban2", color: "#C87941" },
		{ name: "Urban Level 3", key: "urban3", color: "#8B4513" },
	] as const;

	const hasSpecialist = (imp: { specialist: string | null }) =>
		specialistInfo(imp.specialist) != null;

	const placedCount = $derived(
		improvementData.improvements.filter(hasSpecialist).length,
	);

	// Columns are per player (mirror-match safe); filtering stays by nation.
	// Attribution prefers owner_player_xml_id (≥2.6.0 blobs), falling back to
	// nation on older blobs — same convention as the Improvements tab.
	const columnPlayers = $derived(
		players.filter((p) =>
			ownedByPlayer(
				improvementData.improvements,
				p,
				(i) => i.owner_player_xml_id,
				(i) => i.nation,
			).some(hasSpecialist),
		),
	);

	const uniqueNations = $derived(
		[
			...new Set(
				columnPlayers
					.map((p) => p.nation)
					.filter((n): n is string => n != null),
			),
		].sort(),
	);

	const selectedNations = $derived(
		tableState.filters
			.filter((f) => f.startsWith("nation:"))
			.map((f) => f.replace("nation:", "")),
	);

	const displayedPlayers = $derived(
		selectedNations.length > 0
			? columnPlayers.filter(
					(p) => p.nation != null && selectedNations.includes(p.nation),
				)
			: columnPlayers,
	);

	const summaries = $derived(
		displayedPlayers.map((p) =>
			summarizeForPlayer(improvementData.improvements, p),
		),
	);

	type SpecialistPivotRow = {
		key: string;
		label: string;
		sortKey: string;
		counts: Record<number, number>;
		total: number;
	};

	const pivotData = $derived.by(() => {
		const placed = improvementData.improvements.filter(hasSpecialist);
		if (placed.length === 0) return [];

		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- Maps used locally in function, not as reactive state
		const counts = new Map<string, Record<number, number>>();
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- Maps used locally in function, not as reactive state
		const meta = new Map<
			string,
			Omit<SpecialistPivotRow, "counts" | "total">
		>();

		for (const p of columnPlayers) {
			for (const imp of ownedByPlayer(
				placed,
				p,
				(i) => i.owner_player_xml_id,
				(i) => i.nation,
			)) {
				const info = specialistInfo(imp.specialist)!;
				if (kindFilter !== "all" && info.kind !== kindFilter) continue;

				const key = breakOutByLevel ? imp.specialist! : info.class;
				if (!meta.has(key)) {
					const cls = classLabel(info.class);
					// Group rows urban-first, then by class line, then by tier.
					const order = info.kind === "urban" ? 0 : 1;
					const tier = String(info.level ?? 0).padStart(2, "0");
					meta.set(key, {
						key,
						label: breakOutByLevel ? specialistName(imp.specialist!) : cls,
						sortKey: `${order}|${cls}|${tier}`,
					});
				}
				if (!counts.has(key)) counts.set(key, {});
				const row = counts.get(key)!;
				row[p.playerId] = (row[p.playerId] ?? 0) + 1;
			}
		}

		const term = tableState.search.toLowerCase();
		const rows: SpecialistPivotRow[] = [];
		for (const [key, row] of counts) {
			const m = meta.get(key)!;
			if (term && !m.label.toLowerCase().includes(term)) continue;
			const total = displayedPlayers.reduce(
				(sum, p) => sum + (row[p.playerId] ?? 0),
				0,
			);
			rows.push({ ...m, counts: row, total });
		}

		const dir = tableState.sortDirection === "asc" ? 1 : -1;
		rows.sort((a, b) => {
			if (tableState.sortColumn === "total") return (a.total - b.total) * dir;
			if (tableState.sortColumn.startsWith("player:")) {
				const id = Number(tableState.sortColumn.replace("player:", ""));
				return ((a.counts[id] ?? 0) - (b.counts[id] ?? 0)) * dir;
			}
			return a.sortKey.localeCompare(b.sortKey) * dir;
		});
		return rows;
	});

	// Breadth × depth: stacked specialist counts per player, split rural + the
	// three urban tiers. Bar height = breadth; stack mix = maturity.
	const levelStackOption: ChartOption = $derived.by(() => {
		const breakdowns = displayedPlayers.map((p) =>
			levelBreakdownForPlayer(improvementData.improvements, p),
		);
		return {
			...CHART_THEME,
			title: { ...CHART_THEME.title, text: blocks.byLevel.title },
			legend: { show: true, bottom: 0, textStyle: { color: "#FFFFFF" } },
			tooltip: { ...CHART_THEME.tooltip, axisPointer: { type: "shadow" } },
			grid: { left: 16, right: 16, top: 56, bottom: 48, containLabel: true },
			xAxis: { type: "category", data: displayedPlayers.map((p) => p.label) },
			yAxis: { type: "value", minInterval: 1 },
			series: SEGMENTS.map((s) => ({
				name: s.name,
				type: "bar",
				stack: "specialists",
				data: breakdowns.map((b) => b[s.key]),
				itemStyle: { color: s.color },
			})),
		};
	});

	// Coverage, split by the kind of slot: rural tiles and urban buildings are
	// staffed by different economies, and the combined number hid which one a
	// player had actually kept up with.
	// Colours come from SEGMENTS above rather than repeated literals, looked up
	// by key so reordering the ramp can't silently repaint them. This chart has
	// one bar for urban against the ramp's three, and it draws that bar in the
	// middle tier's copper — the midpoint reads as "urban" where either end
	// would read as a particular tier.
	const SEGMENT_COLOR: Record<string, string> = Object.fromEntries(
		SEGMENTS.map((s) => [s.key, s.color]),
	);
	const COVERAGE_SERIES = [
		{ key: "rural", name: "Rural", color: SEGMENT_COLOR.rural },
		{ key: "urban", name: "Urban", color: SEGMENT_COLOR.urban2 },
	] as const;

	const coverageOption: ChartOption = $derived.by(() => ({
		...CHART_THEME,
		title: { ...CHART_THEME.title, text: blocks.slots.title },
		legend: { show: true, bottom: 0, textStyle: { color: "#FFFFFF" } },
		tooltip: {
			...CHART_THEME.tooltip,
			axisPointer: { type: "shadow" },
			formatter: (params: unknown) => {
				const p = (params as { dataIndex: number }[])[0];
				const player = displayedPlayers[p.dataIndex];
				const s = summaries[p.dataIndex];
				if (!player || !s) return "";
				const line = (kind: "rural" | "urban", label: string) => {
					const slots = s.slots[kind];
					return `${label}: ${formatFraction(slots.staffed, slots.built, slotCoverage(slots))}`;
				};
				return (
					tooltipHeading(player.label) +
					`${line("rural", "Rural")}<br/>${line("urban", "Urban")}`
				);
			},
		},
		grid: { left: 16, right: 16, top: 56, bottom: 48, containLabel: true },
		xAxis: { type: "category", data: displayedPlayers.map((p) => p.label) },
		yAxis: { type: "value", max: 100, axisLabel: { formatter: "{value}%" } },
		series: COVERAGE_SERIES.map((sc) => ({
			name: sc.name,
			type: "bar" as const,
			data: summaries.map((s) => {
				const c = slotCoverage(s.slots[sc.key]);
				return c == null ? 0 : Math.round(c * 1000) / 10;
			}),
			itemStyle: { color: sc.color },
			barMaxWidth: 40,
		})),
	}));

	// ─── Side-by-side comparison ──────────────────────────────────────
	// The Military tab's diverging-bar module, split rural / urban and sorted
	// the way the Techs tab sorts specialists — unlock cost, class contiguous,
	// then tier. 1v1 framing, so it renders only for a two-sided game.
	// Built from displayedPlayers, not the raw roster, so the tab's nation
	// filter governs every surface on it: filtering down to one nation leaves
	// no matchup and hides the comparison rather than showing two sides the
	// cards above no longer list.
	const orderedPlayers = $derived(
		orderPlayersLeadFirst(displayedPlayers, leadPlayerId),
	);
	const matchup = $derived(orderedPlayers.length === 2 ? orderedPlayers : null);

	const comparisonPanels = $derived.by(() => {
		const sides = orderedPlayers.map((player) => {
			// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local, not reactive state
			const counts = new Map<string, Map<string, number>>();
			for (const imp of ownedByPlayer(
				improvementData.improvements,
				player,
				(i) => i.owner_player_xml_id,
				(i) => i.nation,
			)) {
				const info = specialistInfo(imp.specialist);
				if (info == null || imp.specialist == null) continue;
				// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local, not reactive state
				const rows = counts.get(info.kind) ?? new Map<string, number>();
				rows.set(imp.specialist, (rows.get(imp.specialist) ?? 0) + 1);
				counts.set(info.kind, rows);
			}
			return counts;
		});
		return (["rural", "urban"] as const)
			.map((kind) => {
				// Raw per-side rows: BuildComparison re-aggregates these and
				// gap-fills against the shared `keys`, so a side that lacks a key
				// just omits it.
				const items = sides.map((s) =>
					[...(s.get(kind)?.entries() ?? [])].map(
						([key, count]): BuildItem => ({ key, count }),
					),
				);
				// Ties break on the displayed name — the order the Economy tab's
				// panels already use — so specialists the table doesn't know, which
				// all share a sort key, don't fall back on whichever side happened
				// to mention them first.
				const keys = comparisonRowKeys(
					items,
					(a, b) =>
						specialistSortKey(a) - specialistSortKey(b) ||
						specialistName(a).localeCompare(specialistName(b)),
				);
				return { label: kind, keys, items };
			})
			.filter((p) => p.keys.length > 0);
	});
</script>

{#if placedCount === 0}
	<p class="p-8 text-center italic text-tan">No specialists found</p>
{:else}
	<!-- The nation filter in the table below also narrows these panels, so they
	     follow it and not only their blocks' own rules. -->
	<!-- Per-player headline metrics: breadth, slots filled per kind, depth. -->
	{#if displayedPlayers.length > 0}
		<div class="mb-4 flex flex-wrap gap-3">
			{#each displayedPlayers as player, i (player.playerId)}
				<div class="min-w-[9rem] flex-1 rounded-lg bg-surface p-3">
					<div class="mb-2 flex items-center gap-1.5">
						{#if player.nation}
							<SpriteIcon
								category="crests"
								value={player.nation}
								size={16}
								alt={nationName(player.nation)}
							/>
						{/if}
						<span class="truncate text-sm font-semibold text-tan"
							>{player.label}</span
						>
					</div>
					<dl class="space-y-1 text-xs text-tan">
						<div class="flex justify-between">
							<dt class="opacity-70">Specialists</dt>
							<dd class="font-bold">{summaries[i].total}</dd>
						</div>
						<div class="flex justify-between">
							<dt class="opacity-70">Rural filled</dt>
							<dd class="font-bold">
								{summaries[i].slots.rural.staffed}/{summaries[i].slots.rural
									.built}
								<span class="opacity-70"
									>{formatPercent(slotCoverage(summaries[i].slots.rural))}</span
								>
							</dd>
						</div>
						<div class="flex justify-between">
							<dt class="opacity-70">Urban filled</dt>
							<dd class="font-bold">
								{summaries[i].slots.urban.staffed}/{summaries[i].slots.urban
									.built}
								<span class="opacity-70"
									>{formatPercent(slotCoverage(summaries[i].slots.urban))}</span
								>
							</dd>
						</div>
						<div class="flex justify-between">
							<dt class="opacity-70">Avg urban level</dt>
							<dd class="font-bold">
								{summaries[i].avgUrbanLevel != null
									? summaries[i].avgUrbanLevel.toFixed(1)
									: "—"}
							</dd>
						</div>
					</dl>
				</div>
			{/each}
		</div>

		<div class="mb-6 grid gap-4 rounded-lg bg-surface p-4 lg:grid-cols-2">
			<div data-block={blocks.byLevel.anchor}>
				<ChartContainer
					option={levelStackOption}
					height="320px"
					title={blocks.byLevel.title}
				/>
			</div>
			<div data-block={blocks.slots.anchor}>
				<ChartContainer
					option={coverageOption}
					height="320px"
					title={blocks.slots.title}
				/>
			</div>
		</div>
	{/if}

	{#if matchup && comparisonPanels.length > 0}
		<div
			data-block={blocks.sideBySide.anchor}
			class="mb-6 rounded-lg bg-surface p-4"
		>
			<h3 class="mb-3 text-base font-bold text-tan">
				{blocks.sideBySide.title}
			</h3>
			<div class="grid gap-3 lg:grid-cols-2">
				{#each comparisonPanels as panel (panel.label)}
					<BuildComparison
						title={KIND_LABELS[panel.label]}
						a={panel.items[0]}
						b={panel.items[1]}
						ca={matchup[0].color}
						cb={matchup[1].color}
						keys={panel.keys}
						iconCategory="specialists"
						labelOf={specialistName}
						showDiff
					/>
				{/each}
			</div>
		</div>
	{/if}

	<div class={TABLE_FRAME_CLASS} data-block={tableAnchor("specialists")}>
		<TableFilterColumn
			bind:search={tableState.search}
			count={`${pivotData.length} ${breakOutByLevel ? "specialists" : "classes"}`}
			chips={selectedNations.map((n) => nationName(n))}
		>
			{#snippet filters()}
				<NationFilterSelect
					nations={uniqueNations}
					bind:value={tableState.filters}
				/>
				<SegmentedChips
					items={KIND_ITEMS}
					value={kindFilter}
					onChange={(k) => {
						// One kind is always filtered on, so pressing the lit item
						// again leaves it lit rather than clearing to no filter —
						// which is what `if (v)` guarded before this was a component.
						if (k !== null) kindFilter = k;
					}}
					ariaLabel="Specialist kind"
				/>
				<Checkbox
					bind:checked={breakOutByLevel}
					labelClass="gap-1.5 text-xs text-tan"
				>
					Break out by level
				</Checkbox>
			{/snippet}
		</TableFilterColumn>

		<!-- Specialists pivot table -->
		<div class="min-w-0 flex-1 overflow-x-auto">
			<table class={TABLE_CLASS}>
				<thead>
					<tr>
						<th
							class="{TABLE_HEADER_TH_CLASS} rounded-l-lg border-l {displayedPlayers.length ===
							0
								? 'rounded-r-lg border-r'
								: ''}"
							onclick={() => toggleSort(tableState, "specialist")}
						>
							<span class="inline-flex items-center gap-1">
								Specialist
								{#if tableState.sortColumn === "specialist"}
									<span class="text-orange">
										{tableState.sortDirection === "asc" ? "↑" : "↓"}
									</span>
								{/if}
							</span>
						</th>
						{#each displayedPlayers as player (player.playerId)}
							<th
								class="{TABLE_HEADER_TH_CLASS} !text-center {displayedPlayers.length ===
								1
									? 'rounded-r-lg border-r'
									: ''}"
								onclick={() =>
									toggleSort(tableState, `player:${player.playerId}`)}
							>
								<span class="inline-flex items-center justify-center gap-1.5">
									{#if player.nation}
										<SpriteIcon
											category="crests"
											value={player.nation}
											size={14}
											alt={nationName(player.nation)}
										/>
									{/if}
									{player.label}
									{#if tableState.sortColumn === `player:${player.playerId}`}
										<span class="text-orange">
											{tableState.sortDirection === "asc" ? "↑" : "↓"}
										</span>
									{/if}
								</span>
							</th>
						{/each}
						{#if displayedPlayers.length > 1}
							<th
								class="{TABLE_HEADER_TH_CLASS} rounded-r-lg border-r !text-center"
								onclick={() => toggleSort(tableState, "total")}
							>
								<span class="inline-flex items-center justify-center gap-1">
									Total
									{#if tableState.sortColumn === "total"}
										<span class="text-orange">
											{tableState.sortDirection === "asc" ? "↑" : "↓"}
										</span>
									{/if}
								</span>
							</th>
						{/if}
					</tr>
				</thead>
				<tbody>
					{#each pivotData as row (row.key)}
						<tr class="group">
							<td
								class="{TABLE_CELL_TD_CLASS} whitespace-nowrap rounded-l-lg {displayedPlayers.length ===
								0
									? 'rounded-r-lg'
									: ''}"
							>
								{row.label}
							</td>
							{#each displayedPlayers as player (player.playerId)}
								<td
									class="{TABLE_CELL_TD_CLASS} whitespace-nowrap !text-center {displayedPlayers.length ===
									1
										? 'rounded-r-lg'
										: ''}"
								>
									{row.counts[player.playerId] ?? 0}
								</td>
							{/each}
							{#if displayedPlayers.length > 1}
								<td
									class="{TABLE_CELL_TD_CLASS} whitespace-nowrap rounded-r-lg !text-center font-bold"
								>
									{row.total}
								</td>
							{/if}
						</tr>
					{:else}
						<tr>
							<td
								colspan={displayedPlayers.length +
									(displayedPlayers.length > 1 ? 2 : 1)}
								class="p-8 text-center italic text-tan"
							>
								No specialists match filters
							</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	</div>
{/if}
