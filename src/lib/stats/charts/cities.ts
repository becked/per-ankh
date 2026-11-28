// Cities tab: expansion-speed win-rate for the corpus.

import type { ChartOption } from "$lib/echarts";
import { getSeriesColor, tooltipHeading } from "$lib/config";
import { formatFraction, formatPercent } from "$lib/utils/formatting";
import type { ChartBundleCore } from "../types";
import {
	AXIS_NAME_X,
	AXIS_NAME_Y,
	BAR_WIDTH,
	CHART_THEME,
	COMMON_GRID,
} from "./helpers";

// Win rate vs. expansion speed: win rate per 5th-city-founding-turn bucket,
// ordered fastest → slowest (with "never" — fewer than 5 cities — last).
// Empty buckets are dropped so a sparse corpus doesn't show gaps.
export function expansionWinRateOption(bundle: ChartBundleCore): ChartOption {
	const order = ["≤25", "26–50", "51–75", "76–100", "101–150", "151+", "never"];
	const rows = order
		.map((b) => bundle.expansionWinRate.find((x) => x.bucket === b))
		.filter((x): x is NonNullable<typeof x> => x != null && x.games > 0);
	return {
		...CHART_THEME,
		tooltip: {
			...CHART_THEME.tooltip,
			axisPointer: { type: "shadow" },
			formatter: (params: unknown) => {
				const p = (params as { dataIndex: number }[])[0];
				const r = rows[p.dataIndex];
				if (!r) return "";
				return (
					tooltipHeading(`5th city: ${r.bucket}`) +
					`Wins: ${formatFraction(r.wins, r.games, r.rate)}`
				);
			},
		},
		grid: COMMON_GRID,
		xAxis: {
			type: "category",
			data: rows.map((r) => r.bucket),
			name: "Turn 5th city founded",
			...AXIS_NAME_X,
		},
		yAxis: {
			type: "value",
			name: "Win rate",
			min: 0,
			max: 1,
			axisLabel: { formatter: (v: number) => formatPercent(v) },
			...AXIS_NAME_Y,
		},
		series: [
			{
				type: "bar",
				barWidth: BAR_WIDTH,
				// One rotation color per bucket. Seven buckets against eight
				// colors, so this chart never reaches the wrap.
				data: rows.map((r, i) => ({
					value: r.rate,
					itemStyle: { color: getSeriesColor(i) },
				})),
			},
		],
	};
}
