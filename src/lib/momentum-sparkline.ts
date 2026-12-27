// The momentum sparkline: a duel's per-turn win probability as one line for
// the first player, with the area between it and the 50% midline filled in
// the colour of whoever leads. No axes, and a tooltip that names the chart,
// because the surfaces that draw it give it no title.
// Surfaces draw it through $lib/game-sparkline, which falls back to VP.

import { cardPlayerOrder } from "$lib/card-player-order";
import type { ChartOption } from "$lib/echarts";
import {
	CHART_REFERENCE_LINE_COLOR,
	CHART_THEME,
	getNationChartColor,
	tooltipComparison,
	tooltipRow,
} from "$lib/config";
import { formatPercent, nationName, turnLabel } from "$lib/utils/formatting";

export interface MomentumSparklineSide {
	player_name: string;
	nation: string | null;
	// p is P(this side wins), 0 to 1.
	momentum_series: Array<{ turn: number; p: number }>;
}

// The duel's two sides as the chart takes them, from a game card's roster in
// the card's order (cardPlayerOrder). Null unless exactly two players carry a
// momentum series, which is a duel the momentum model has scored.
export function momentumSides<
	P extends MomentumSparklineSide & {
		is_uploader: boolean;
		player_index: number;
	},
>(players: readonly P[]): P[] | null {
	const scored = cardPlayerOrder(players).filter(
		(p) => p.momentum_series.length > 0,
	);
	return scored.length === 2 ? scored : null;
}

function sideName(side: MomentumSparklineSide | undefined): string {
	if (!side) return "";
	return side.nation
		? `${side.player_name} (${nationName(side.nation)})`
		: side.player_name;
}

// `sides` holds the duel's two players. The curve is the first one's.
export function momentumSparklineOption(
	sides: readonly MomentumSparklineSide[],
): ChartOption {
	const [a, b] = sides;
	const curve = a?.momentum_series ?? [];
	return {
		animation: false,
		grid: { left: 2, right: 2, top: 4, bottom: 2 },
		xAxis: { type: "value", show: false, min: 1 },
		yAxis: { type: "value", show: false, min: 0, max: 100 },
		tooltip: {
			...CHART_THEME.tooltip,
			formatter: (params: unknown) => {
				const arr = params as Array<{
					seriesName: string;
					value: [number, number];
					color: string;
				}>;
				const main = arr.filter((x) => x.seriesName !== "");
				if (main.length === 0) return "";
				const turn = main[0].value[0];
				return (
					"Momentum<br/>" +
					tooltipComparison(
						turnLabel(turn),
						main.map((p) =>
							tooltipRow(
								p.color,
								p.seriesName,
								formatPercent(p.value[1] / 100),
							),
						),
					)
				);
			},
		},
		series: [
			...([0, 1] as const).map((index) => ({
				name: "",
				type: "line" as const,
				silent: true,
				showSymbol: false,
				// The axis pointer highlights every series it crosses, and these
				// two clamp to 50, so the midline would grow a dot of its own.
				// `symbol: "none"` is what suppresses it (see MomentumPanel).
				symbol: "none",
				lineStyle: { opacity: 0 },
				areaStyle: {
					origin: 50,
					color: getNationChartColor(sides[index]?.nation ?? null, index),
					opacity: 0.25,
				},
				data: curve.map((pt) => [
					pt.turn,
					index === 0 ? Math.max(50, pt.p * 100) : Math.min(50, pt.p * 100),
				]),
			})),
			{
				name: sideName(a),
				type: "line" as const,
				showSymbol: false,
				sampling: "lttb" as const,
				lineStyle: { width: 1.5 },
				itemStyle: {
					color: getNationChartColor(a?.nation ?? null, 0),
				},
				data: curve.map((pt) => [pt.turn, pt.p * 100]),
				markLine: {
					silent: true,
					symbol: "none",
					label: { show: false },
					lineStyle: {
						color: CHART_REFERENCE_LINE_COLOR,
						type: "solid",
						width: 1,
					},
					data: [{ yAxis: 50 }],
				},
			},
			{
				name: sideName(b),
				type: "line" as const,
				showSymbol: false,
				// Invisible mirror so the tooltip names both sides; the visual is
				// the single line + fills above.
				lineStyle: { opacity: 0 },
				itemStyle: {
					color: getNationChartColor(b?.nation ?? null, 1),
				},
				data: (b?.momentum_series ?? []).map((pt) => [pt.turn, pt.p * 100]),
			},
		],
	};
}
