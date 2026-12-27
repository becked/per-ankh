<script lang="ts">
	import type { LawAdoptionHistory } from "$lib/types/LawAdoptionHistory";
	import type { ChartOption } from "$lib/echarts";
	import ChartContainer from "$lib/ChartContainer.svelte";
	import {
		formatEnum,
		formatInteger,
		nationName,
		turnLabel,
	} from "$lib/utils/formatting";
	import {
		CHART_THEME,
		getNationChartColor,
		tooltipComparison,
		tooltipDetail,
		tooltipRow,
	} from "$lib/config";
	import { LAW_TO_CLASS } from "$lib/generated/law-classes";
	import LawComparison from "./LawComparison.svelte";
	import {
		type DetailPlayer,
		filledLineStyle,
		orderPlayersLeadFirst,
	} from "./helpers";
	import type { TabBlocks } from "./tab-blocks";

	let {
		blocks,
		players,
		lawAdoptionHistory,
		leadPlayerId = null,
		chartFilter = $bindable<Record<string, boolean>>({}),
	}: {
		blocks: TabBlocks<"laws">;
		players: DetailPlayer[];
		lawAdoptionHistory: LawAdoptionHistory[];
		// The seat to lead with — resolved by `leadPlayerId` (helpers.ts).
		leadPlayerId?: number | null;
		chartFilter?: Record<string, boolean>;
	} = $props();

	// Resolved identity lookup (stable label + color per player), keyed by the
	// player id every per-player array carries. Mirror-match safe.
	const playerById = $derived(new Map(players.map((p) => [p.playerId, p])));

	// Per-series (same order as lawAdoptionHistory) map of turn → adoption
	// descriptions for the chart tooltip. Walking each player's adoptions in
	// order and tracking the current law per class lets a same-class
	// replacement read as a switch ("Epics → Exploration"); adoptions that
	// share a turn are grouped so one (possibly overlapping) dot lists them all.
	const adoptionLabelsBySeries = $derived(
		lawAdoptionHistory.map((player) => {
			const currentByClass: Record<string, string> = {};
			const byTurn: Record<number, string[]> = {};
			for (const d of player.data) {
				if (d.law_name == null) continue;
				const cls = LAW_TO_CLASS[d.law_name];
				const prior = cls != null ? currentByClass[cls] : undefined;
				const label =
					prior != null && prior !== d.law_name
						? `Switched ${formatEnum(prior, "LAW_")} → ${formatEnum(d.law_name, "LAW_")}`
						: `Adopted ${formatEnum(d.law_name, "LAW_")}`;
				const existing = byTurn[d.turn];
				if (existing) existing.push(label);
				else byTurn[d.turn] = [label];
				if (cls != null) currentByClass[cls] = d.law_name;
			}
			return byTurn;
		}),
	);

	// ─── Chart option ─────────────────────────────────────────────────
	const lawAdoptionChartOption = $derived(
		lawAdoptionHistory.length > 0
			? (() => {
					const histories = lawAdoptionHistory;
					const maxLawCount = Math.max(
						...histories.flatMap((player) =>
							player.data.map((d) => d.law_count),
						),
					);
					const finalTurn = Math.max(
						...histories.flatMap((player) => player.data.map((d) => d.turn)),
					);
					const seriesLabels = histories.map(
						(p) => playerById.get(p.player_id)?.label ?? nationName(p.nation),
					);

					return {
						...CHART_THEME,
						title: {
							...CHART_THEME.title,
							text: blocks.adoption.title,
						},
						legend: {
							show: false,
							data: seriesLabels,
							selected: chartFilter,
						},
						tooltip: {
							trigger: "axis",
							// Points are sparse (one per adoption), so snap the axis
							// pointer to the nearest event and drive the tooltip off the
							// axis — hovering anywhere works, matching the other charts.
							axisPointer: { snap: true },
							formatter: (params: unknown) => {
								const arr = params as Array<{
									color: string;
									seriesName: string;
									seriesIndex: number;
									data: [number, number, string | null];
								}>;
								if (arr.length === 0) return "";
								const turn = arr[0].data[0];
								const rows = arr.map((p) => {
									const [, count, lawName] = p.data;
									const row = tooltipRow(
										p.color,
										p.seriesName,
										formatInteger(count),
									);
									if (!lawName) return row;
									const labels = adoptionLabelsBySeries[p.seriesIndex]?.[turn];
									return (
										row +
										tooltipDetail(
											labels && labels.length > 0
												? labels.join("; ")
												: `Adopted ${formatEnum(lawName, "LAW_")}`,
										)
									);
								});
								return tooltipComparison(turnLabel(turn), rows);
							},
						},
						grid: {
							left: 60,
							right: 40,
							top: 80,
							bottom: 60,
						},
						xAxis: {
							type: "value",
							name: "Turn",
							nameLocation: "middle",
							nameGap: 30,
							splitLine: { show: false },
							max: finalTurn,
						},
						yAxis: {
							type: "value",
							name: "Number of Laws",
							nameLocation: "middle",
							nameGap: 40,
							max: maxLawCount + 2,
						},
						series: histories.map((player, i) => {
							const rp = playerById.get(player.player_id);
							const color = rp?.color ?? getNationChartColor(player.nation, i);
							return {
								name: rp?.label ?? nationName(player.nation),
								type: "line" as const,
								data: player.data.map((d) => [d.turn, d.law_count, d.law_name]),
								itemStyle: { color },
								// Milestone markers stay hidden until hover (per the shared
								// look) but still name the adopted law in the tooltip.
								symbol: (value: [number, number, string | null]) =>
									value[2] ? "circle" : "none",
								symbolSize: 8,
								emphasis: {
									symbolSize: 12,
								},
								...filledLineStyle(color),
								...(i === 0
									? {
											markLine: {
												silent: true,
												symbol: "none",
												label: { show: false },
												lineStyle: {
													type: "dashed" as const,
													color: "#666666",
													width: 1,
												},
												data: [{ yAxis: 4 }, { yAxis: 7 }],
											},
										}
									: {}),
							};
						}),
					} as ChartOption;
				})()
			: null,
	);
</script>

{#if blocks.adoption.shows && lawAdoptionChartOption}
	<div
		data-block={blocks.adoption.anchor}
		class="mb-4 rounded-lg p-4"
		style="background-color: rgb(var(--color-surface));"
	>
		<ChartContainer
			option={lawAdoptionChartOption}
			height="400px"
			title={blocks.adoption.title}
		/>
	</div>
{:else}
	<p class="p-8 text-center italic text-tan">No law adoption data available</p>
{/if}

{#if blocks.byTurn.shows}
	<LawComparison
		block={blocks.byTurn}
		players={orderPlayersLeadFirst(players, leadPlayerId)}
		{lawAdoptionHistory}
	/>
{/if}
