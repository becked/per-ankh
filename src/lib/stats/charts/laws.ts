// Laws tab option builders.

import type { ChartOption } from "$lib/echarts";
import { getSeriesColor, tooltipHeading } from "$lib/config";
import { formatInteger } from "$lib/utils/formatting";
import type { ChartBundleCore } from "../types";
import {
	ALL_NATIONS,
	AXIS_NAME_X,
	BAR_WIDTH,
	CHART_THEME,
	COMMON_GRID,
	fmtLaw,
	nationLabel,
} from "./helpers";

// Nations present in the law data, most-played first — drives the selector in
// LawsStatsPanel (and its default, after the ALL_NATIONS entry). lawTiming has
// the broadest coverage (any civic law), so derive from it.
export function lawNations(bundle: ChartBundleCore): string[] {
	const games = new Map(bundle.nationWinRate.map((r) => [r.nation, r.games]));
	const set = new Set<string>();
	for (const r of bundle.lawTiming)
		if (r.nation !== ALL_NATIONS) set.add(r.nation);
	return [...set].sort((a, b) => (games.get(b) ?? 0) - (games.get(a) ?? 0));
}

export function lawTimingOption(
	bundle: ChartBundleCore,
	nation: string,
): ChartOption {
	const rows = bundle.lawTiming
		.filter((r) => r.nation === nation)
		.sort((a, b) => a.median_turn - b.median_turn)
		.slice(0, 25);
	return {
		...CHART_THEME,
		title: { ...CHART_THEME.title, text: "Law adoption" },
		tooltip: {
			...CHART_THEME.tooltip,
			axisPointer: { type: "shadow" },
			formatter: (params: unknown) => {
				const p = (params as { dataIndex: number }[])[0];
				const row = rows[p.dataIndex];
				if (!row) return "";
				const spread =
					row.p25_turn != null && row.p75_turn != null
						? ` (P25–P75: ${formatInteger(row.p25_turn)}–${formatInteger(row.p75_turn)})`
						: "";
				// Adoption events by focal seats, not players: a player who
				// re-adopts a law counts twice (cloud/src/stats/aggregate.ts).
				return (
					tooltipHeading(fmtLaw(row.law)) +
					`Median turn: ${formatInteger(row.median_turn)}${spread}<br/>` +
					`Adoptions: ${formatInteger(row.count)}`
				);
			},
		},
		grid: { ...COMMON_GRID, left: 160, top: 64 },
		xAxis: { type: "value", name: "Median turn", ...AXIS_NAME_X },
		yAxis: {
			type: "category",
			data: rows.map((r) => fmtLaw(r.law)),
			// Left-align labels at the grid's left edge (margin ≈ grid.left),
			// matching the Nations/Families convention.
			axisLabel: { interval: 0, align: "left", margin: 152 },
			inverse: true,
		},
		series: [
			{
				type: "bar",
				barWidth: BAR_WIDTH,
				data: rows.map((r, i) => ({
					value: r.median_turn,
					itemStyle: { color: getSeriesColor(i) },
				})),
			},
		],
	};
}

// The chart's title, shared with LawsStatsPanel so the in-chart title and the
// container's fullscreen label can't drift apart.
//
// `nationInTitle` is false where the panel doesn't own the nation control
// (/stats, which has a page-level facet). See familyNationPicksTitle for why
// the nation is then not the panel's to name.
export function openingLawsTitle(
	nation: string,
	nationInTitle: boolean,
): string {
	return nationInTitle
		? `${nationLabel(nation)} opening law sequence`
		: "Opening law sequence";
}

// For one nation: the most common order-insensitive four-law openings as
// horizontal bars, most common at the top. The label is the four law names
// joined with "+" (order dropped); the tooltip carries the sample size.
//
// `countLabel` names that sample. The count is one per focal seat, and the
// caller knows what a seat is: a game on a profile, whose only focal seat is
// the owner's, and a player on /stats. StatsView passes it down, as it does
// for the yields overlay.
export function openingLawsOption(
	bundle: ChartBundleCore,
	nation: string,
	nationInTitle: boolean,
	countLabel = "Games",
): ChartOption {
	const isAll = nation === ALL_NATIONS;
	// "All nations": collapse the same four-law set across nations (order is
	// already dropped) and sum counts. Otherwise restrict to the chosen nation.
	const grouped = new Map<string, { laws: string[]; count: number }>();
	for (const o of bundle.openingLaws) {
		if (!isAll && o.nation !== nation) continue;
		const key = o.laws.join("|");
		const e = grouped.get(key) ?? { laws: o.laws, count: 0 };
		e.count += o.count;
		grouped.set(key, e);
	}
	const rows = [...grouped.values()]
		.sort((a, b) => b.count - a.count)
		.slice(0, 15);
	const label = (laws: string[]) => laws.map(fmtLaw).join(" + ");
	return {
		...CHART_THEME,
		title: {
			...CHART_THEME.title,
			text: openingLawsTitle(nation, nationInTitle),
		},
		tooltip: {
			...CHART_THEME.tooltip,
			axisPointer: { type: "shadow" },
			formatter: (params: unknown) => {
				const p = (params as { dataIndex: number }[])[0];
				const row = rows[p.dataIndex];
				if (!row) return "";
				return (
					tooltipHeading(label(row.laws)) +
					`${countLabel}: ${formatInteger(row.count)}`
				);
			},
		},
		grid: { ...COMMON_GRID, left: 360, top: 64 },
		xAxis: { type: "value", name: "Count", ...AXIS_NAME_X },
		yAxis: {
			type: "category",
			data: rows.map((r) => label(r.laws)),
			// Left-align labels at the grid's left edge (margin ≈ grid.left).
			axisLabel: { interval: 0, align: "left", margin: 352 },
			// Sorted by count desc; inverse puts the most common at the top.
			inverse: true,
		},
		series: [
			{
				type: "bar",
				barWidth: BAR_WIDTH,
				data: rows.map((r, i) => ({
					value: r.count,
					itemStyle: { color: getSeriesColor(i) },
				})),
			},
		],
	};
}
