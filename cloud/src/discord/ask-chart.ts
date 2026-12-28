// The chart in the Discord bot's /per-ankh ask reply, as an SVG string (issue
// #520).
//
// A horizontal bar chart: one bar per row, in the order the query returned
// them, with the row's label on the left and its measure value on the right. A
// list of games has a column of save dates after the labels.
// One row has nothing to compare, so it gets the same panel without a bar.
// Explore shows an answer as a table and draws no chart, so this has no site
// counterpart to match.
//
// Built the way the link-preview card is (../og-card/card-svg.ts): geometry is
// computed from the constants below, text is hard-clipped to its box so no
// font metrics are needed, and renderCardPng (../og-card/raster.ts) turns the
// string into the PNG. The baked faces are Latin, so a label made entirely of
// other codepoints draws nothing. The reply's Explore link shows the name.

import { CHART_THEME, getSeriesColor } from "../../../src/lib/config/charts";
import { getNationChartColor } from "../../../src/lib/config/nations";
import { CARD_WIDTH } from "../../../src/lib/og-card";
import {
	baselineIn,
	clipRect,
	lineBox,
	rect,
	text,
	WEIGHT_NORMAL,
} from "../og-card/svg";

export interface ChartRow {
	// The row's dimension values, as the Explore table names them.
	label: string;
	// The save date, when the row stands for a game. Null is a game with none.
	date?: string | null;
	// The measure, as the Explore table formats it.
	value: string;
	// The measure as a number, for the bar's length. Null draws no bar.
	amount: number | null;
	// The nation the row stands for, which colours its bar. Set only when the
	// answer has one row per nation. Null is the row with no recorded nation.
	nation?: string | null;
}

// The chart shows the first rows of an answer and no more.
export const CHART_MAX_ROWS = 10;

// The chart is as wide as the link-preview card (CARD_WIDTH), the size Discord
// lays a large image out at.
const PAD = 32;
const ROW_HEIGHT = 44;
const ROW_GAP = 12;
const COLUMN_GAP = 24;
const LABEL_WIDTH = 400;
// Fits a YYYY-MM-DD date at FONT_SIZE.
const DATE_WIDTH = 172;
const VALUE_WIDTH = 160;
const BAR_HEIGHT = 28;
const BAR_RADIUS = 4;
const FONT_SIZE = 28;

const VALUE_LEFT = CARD_WIDTH - PAD - VALUE_WIDTH;

const TEXT_COLOR = CHART_THEME.textStyle.color;

export function buildAskChartSvg(answerRows: readonly ChartRow[]): string {
	const rows = answerRows.slice(0, CHART_MAX_ROWS);
	const height =
		2 * PAD + rows.length * ROW_HEIGHT + (rows.length - 1) * ROW_GAP;
	// Bars share one scale, from zero to the largest value drawn.
	const max = Math.max(0, ...rows.map((r) => r.amount ?? 0));
	const hasBars = rows.length > 1;
	const hasDates = rows.some((r) => r.date != null);
	const dateSpace = hasDates ? DATE_WIDTH + COLUMN_GAP : 0;
	const labelWidth = hasBars
		? LABEL_WIDTH
		: VALUE_LEFT - COLUMN_GAP - PAD - dateSpace;
	const dateLeft = PAD + labelWidth + COLUMN_GAP;
	const barLeft = dateLeft + dateSpace;
	const barWidth = VALUE_LEFT - COLUMN_GAP - barLeft;
	const textTop = (ROW_HEIGHT - lineBox(FONT_SIZE)) / 2;

	const defs: string[] = [];
	const body: string[] = [
		rect(0, 0, CARD_WIDTH, height, CHART_THEME.backgroundColor),
	];
	rows.forEach((row, i) => {
		const y = PAD + i * (ROW_HEIGHT + ROW_GAP);
		const baseline = baselineIn(y + textTop, FONT_SIZE);
		defs.push(
			clipRect(`label-${i}`, PAD, y, labelWidth, ROW_HEIGHT),
			clipRect(`value-${i}`, VALUE_LEFT, y, VALUE_WIDTH, ROW_HEIGHT),
		);
		body.push(
			text(PAD, baseline, row.label, {
				size: FONT_SIZE,
				fill: TEXT_COLOR,
				weight: WEIGHT_NORMAL,
				clip: `label-${i}`,
			}),
		);
		if (row.date != null) {
			defs.push(clipRect(`date-${i}`, dateLeft, y, DATE_WIDTH, ROW_HEIGHT));
			body.push(
				text(dateLeft, baseline, row.date, {
					size: FONT_SIZE,
					fill: TEXT_COLOR,
					weight: WEIGHT_NORMAL,
					clip: `date-${i}`,
				}),
			);
		}
		const amount = row.amount ?? 0;
		if (hasBars && max > 0 && amount > 0) {
			body.push(
				rect(
					barLeft,
					y + (ROW_HEIGHT - BAR_HEIGHT) / 2,
					(amount / max) * barWidth,
					BAR_HEIGHT,
					row.nation === undefined
						? getSeriesColor(i)
						: getNationChartColor(row.nation, i),
					BAR_RADIUS,
				),
			);
		}
		body.push(
			text(CARD_WIDTH - PAD, baseline, row.value, {
				size: FONT_SIZE,
				fill: TEXT_COLOR,
				weight: WEIGHT_NORMAL,
				anchor: "end",
				clip: `value-${i}`,
			}),
		);
	});

	return (
		`<svg xmlns="http://www.w3.org/2000/svg" width="${CARD_WIDTH}" height="${height}" viewBox="0 0 ${CARD_WIDTH} ${height}">` +
		`<defs>${defs.join("")}</defs>` +
		body.join("") +
		`</svg>`
	);
}
