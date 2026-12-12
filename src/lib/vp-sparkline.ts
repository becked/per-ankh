// The victory-points sparkline drawn by the home page's recent-save card and
// the tournament match popover: one line per seat, no axes, and a tooltip
// that names the chart because the card has no title. The two cards read
// different shapes (`vp_series` off the public feed, `player_history` off the
// blob), so each maps its rows to `VpSparklineSeat` and the option is built
// here once. Two inline copies are how #210 was one defect in two files.

import type { ChartOption } from "$lib/echarts";
import {
	CHART_THEME,
	getNationChartColor,
	tooltipComparison,
	tooltipRow,
} from "$lib/config";
import { formatInteger, nationName, turnLabel } from "$lib/utils/formatting";
import { withEndStateTotal } from "$lib/utils/victory-point-series";

export interface VpSparklineSeat {
	playerName: string;
	nation: string | null;
	// The seat's recorded `[turn, points]` samples.
	points: Array<[number, number | null]>;
	// The end-state total that replaces the last sample (`withEndStateTotal`).
	endStateTotal: number | null | undefined;
}

export function vpSparklineOption(
	seats: VpSparklineSeat[],
	totalTurns: number | null,
): ChartOption {
	return {
		animation: false,
		backgroundColor: "transparent",
		grid: { left: 4, right: 4, top: 4, bottom: 4 },
		xAxis: {
			type: "value",
			show: false,
			min: 0,
			max: totalTurns != null && totalTurns > 0 ? totalTurns : undefined,
		},
		yAxis: { type: "value", show: false, min: 0 },
		tooltip: {
			...CHART_THEME.tooltip,
			trigger: "axis",
			formatter: (params: unknown) => {
				const arr = params as Array<{
					seriesName: string;
					value: [number, number | null];
					color: string;
				}>;
				if (!arr.length) return "";
				const turn = arr[0].value[0];
				return (
					"Victory Points (VP)<br/>" +
					tooltipComparison(
						turnLabel(turn),
						arr.map((p) =>
							tooltipRow(p.color, p.seriesName, formatInteger(p.value[1])),
						),
					)
				);
			},
		},
		series: seats.map((seat, i) => ({
			name: `${seat.playerName}${seat.nation ? ` (${nationName(seat.nation)})` : ""}`,
			type: "line",
			showSymbol: false,
			smooth: true,
			sampling: "lttb",
			lineStyle: { width: 1.5 },
			// `itemStyle` is the series colour: the line, the tooltip swatch
			// and the hover symbol all read it. A colour on `lineStyle` paints
			// the line alone, which is what left the swatches on ECharts'
			// default palette (#210).
			itemStyle: { color: getNationChartColor(seat.nation, i) },
			data: withEndStateTotal(
				seat.points.map(([turn, points]): [number, number | null] => [
					turn,
					points ?? 0,
				]),
				seat.endStateTotal,
			),
		})),
	};
}
