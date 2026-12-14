/**
 * Chart Configuration
 *
 * This module defines color palettes and theme configuration for data
 * visualization using Apache ECharts. Two palettes live here and are not
 * interchangeable: CHART_COLORS, a warm fallback ramp for a civilization with
 * no color of its own, and SERIES_COLORS, the categorical rotation taken from
 * Old World's own yield palette. Each says which it is below.
 */

import { YIELD_COLORS } from "../generated/yield-colors";
import { escapeHtml, turnLabel } from "../utils/formatting";
import { PAGE_BACKGROUND } from "./theme";

/**
 * Warm fallback ramp, indexed by series ordinal.
 *
 * This is the palette a *civilization* falls back to when it has no color of
 * its own — an unrecognized nation or family, or a mirror match where two
 * players share one nation and need telling apart (see `getNationChartColor`,
 * `getFamilyChartColor`). Its six tones sit inside a 37-degree hue arc, which
 * is what makes it read as one family of browns rather than six categories;
 * for a rotation that has to keep N series apart, use `SERIES_COLORS` below.
 *
 * Color names reference standard web color naming:
 * - Copper (#C87941)
 * - Saddle Brown (#8B4513)
 * - Peru (#CD853F)
 * - Sienna (#A0522D)
 * - Chocolate (#D2691E)
 * - Dark Goldenrod (#B8860B)
 */
export const CHART_COLORS = [
	"#C87941", // Copper
	"#8B4513", // Saddle Brown
	"#CD853F", // Peru
	"#A0522D", // Sienna
	"#D2691E", // Chocolate
	"#B8860B", // Dark Goldenrod
] as const;

/**
 * The self-hosted UI face, named once for the two places below that have to
 * agree: the stack leads with it, and the `document.fonts` probe asks after
 * it. A probe for a family the stack doesn't name would settle nothing.
 */
const UI_FONT_FAMILY = "Inter Variable";

/**
 * The UI font stack, mirroring `html, body` in src/app.css — which is the
 * source of truth, and where the @font-face and the reasoning live. ECharts
 * draws to a canvas rather than to the DOM, so it can't inherit the stack and
 * needs its own copy; a change there belongs here too.
 */
const CHART_FONT_FAMILY = `"${UI_FONT_FAMILY}", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif`;

/**
 * Font shorthand for probing `document.fonts` in Chart.svelte, which redraws
 * a chart that painted before the webfont arrived. Inter ships upright and
 * italic as separate faces, but no chart option sets `fontStyle`, so the
 * upright is the only one a chart draws — and each face is a single variable
 * file, so one size settles whether it has landed.
 */
export const CHART_FONT_PROBE = `12px "${UI_FONT_FAMILY}"`;

/**
 * Default ECharts theme configuration
 *
 * Provides consistent styling across all charts in the application.
 */
export const CHART_THEME = {
	// The page background the chart sits on, so the canvas ground and the
	// surface around it are one colour (./theme).
	backgroundColor: PAGE_BACKGROUND,
	animation: false, // Disable initial animation for smoother page transitions
	textStyle: {
		fontFamily: CHART_FONT_FAMILY,
		color: "#FFFFFF", // White text for dark background
	},
	title: {
		left: "center",
		textStyle: {
			color: "#FFFFFF",
			fontSize: 20,
		},
	},
	legend: {
		show: false, // Hide legend - colors consistently represent nations, info available in tooltips
	},
	tooltip: {
		trigger: "axis",
	},
} as const;

/**
 * Get a chart color by index, with automatic wrapping for datasets
 * with more series than available colors.
 *
 * @param index - Zero-based index of the data series
 * @returns Hex color code
 */
export function getChartColor(index: number): string {
	return CHART_COLORS[index % CHART_COLORS.length];
}

/**
 * Categorical rotation, drawn from Old World's own yield palette.
 *
 * Where `CHART_COLORS` is a fallback ramp of six browns, this is the palette
 * for a chart that needs its rows told apart — one color per bar on the laws,
 * tech and cities charts, one per person on the tournament standings and
 * caster bars. It is a subset of `YIELD_COLORS`: the eight that survive a pairwise
 * separation floor, taking each pair's distance as the *worse* of normal and
 * deuteranopic vision, so a red-green viewer sees the same eight categories.
 *
 * Closest surviving pair is Stone/Discontent at 0.056 in OKLab; the seven
 * dropped (Culture, Growth, Legitimacy, Maintenance, Money, Orders, Training)
 * each collided with a survivor below that. For scale, `CHART_COLORS`
 * bottoms out at 0.017 (Chocolate/Dark Goldenrod, deuteranopic) — close
 * enough to read as a repeat.
 *
 * The order is cyclic, not the yields' own: it maximizes the distance between
 * *neighbouring* indices, including the wrap from the last back to the first.
 * That matters most on the charts that outrun it — a 25-row tech or law chart
 * laps the palette three times — because it means a bar never sits next to a
 * near-twin of itself, and the seam where the rotation restarts contrasts as
 * hard as any other step. Adjacent separation never drops below 0.187.
 * Reordering this array is a design change, not a cosmetic one.
 */
export const SERIES_COLORS = [
	YIELD_COLORS.YIELD_HAPPINESS,
	YIELD_COLORS.YIELD_WOOD,
	YIELD_COLORS.YIELD_IRON,
	YIELD_COLORS.YIELD_STONE,
	YIELD_COLORS.YIELD_CIVICS,
	YIELD_COLORS.YIELD_SCIENCE,
	YIELD_COLORS.YIELD_FOOD,
	YIELD_COLORS.YIELD_DISCONTENT,
] as const;

/**
 * Get a categorical series color by index, wrapping past the end of the
 * palette. The wrap is a real repeat — see `SERIES_COLORS` on why the order
 * is chosen so the seam contrasts.
 *
 * @param index - Zero-based index of the data series
 * @returns Hex color code
 */
export function getSeriesColor(index: number): string {
	return SERIES_COLORS[index % SERIES_COLORS.length];
}

/**
 * Subdued reference line (e.g. the momentum chart's 50% midline):
 * warm gray between the theme's surface browns and its text creams, so the
 * line reads as furniture rather than another data series.
 */
export const CHART_REFERENCE_LINE_COLOR = "#6b6459";

/**
 * The app's orange accent (`--color-orange`), for chart chrome that marks
 * where the reader is pointing — the axis pointer's turn label. Hex rather
 * than the CSS variable because charts paint to canvas, which can't resolve
 * `rgb(var(--color-orange))`.
 */
export const CHART_ACCENT_COLOR = "#FFA500";

/**
 * Shades for the two hover surfaces a chart tab draws: the ECharts tooltip —
 * styled for every chart at once by the `perankh` theme in $lib/echarts — and
 * the rich marker tips a tab builds as HTML for its EventRail. They share one
 * surface because they sit a few pixels apart — a tip hanging below the plot
 * whose tooltip is above it.
 *
 * Hex rather than Tailwind classes or CSS variables: an ECharts option object
 * can reach neither, and the rail tips are built as inline-styled HTML by the
 * same formatters. TOOLTIP_SURFACE is `--color-surface-deep` and
 * TOOLTIP_BORDER is `--color-border-subtle` (src/app.css) — a change there
 * belongs here too.
 */
export const TOOLTIP_TEXT = "#cfc9bd";
export const TOOLTIP_MUTED = "#9b948a";
export const TOOLTIP_SURFACE = "#1a1510";
export const TOOLTIP_BORDER = "#3a352f";

/**
 * Tooltip markup, for the two kinds of tooltip a chart shows.
 *
 * A *comparison* tooltip has one row per series at a turn or category. Charts
 * that leave the text to ECharts get its default row: marker, name, value
 * right-aligned. A formatter that lists one row per series builds the same
 * markup with `tooltipComparison` and `tooltipRow`, so the two look alike, and
 * puts per-row detail on a `tooltipDetail` line under its row.
 *
 * A *fact* tooltip describes one hovered subject. It opens with
 * `tooltipHeading`, then one `Label: value` line per fact, joined with `<br/>`.
 *
 * The row markup copies ECharts 6.1's: `wrapBlockHTML`, `wrapInlineNameHTML`,
 * `wrapInlineValueHTML` and `buildSection` in
 * node_modules/echarts/lib/component/tooltip/tooltipMarkup.js, and the item
 * branch of `getTooltipMarker` in node_modules/echarts/lib/util/format.js.
 * ECharts also writes a colour, size and weight onto each name and value. The
 * copies leave those off: the `perankh` theme in $lib/echarts sets the same
 * three on the tooltip box, and the spans inherit them.
 *
 * Text is escaped here, as ECharts escapes its own rows, because series names
 * carry player names from the save. A `header` is trusted text such as
 * `turnLabel(turn)`.
 */
const TOOLTIP_BLOCK_GAP = 10;

function tooltipBlock(content: string, topGap: number): string {
	return (
		`<div style="margin: ${topGap}px 0 0;line-height:1;">` +
		`${content}<div style="clear:both"></div></div>`
	);
}

export function tooltipMarker(color: string): string {
	return (
		`<span style="display:inline-block;margin-right:4px;border-radius:10px;` +
		`width:10px;height:10px;background-color:${escapeHtml(color)};"></span>`
	);
}

export function tooltipRow(color: string, name: string, value: string): string {
	return tooltipBlock(
		tooltipMarker(color) +
			`<span style="margin-left:2px">${escapeHtml(name)}</span>` +
			`<span style="float:right;margin-left:20px">${escapeHtml(value)}</span>`,
		0,
	);
}

export function tooltipComparison(header: string, rows: string[]): string {
	const body = rows
		.map((row, i) => tooltipBlock(row, i > 0 ? TOOLTIP_BLOCK_GAP : 0))
		.join("");
	return tooltipBlock(
		`<div style="line-height:1;">${header}</div>` +
			tooltipBlock(body, TOOLTIP_BLOCK_GAP),
		0,
	);
}

// The 16px indent is the marker's 10px width, its 4px right margin and the
// name's 2px left margin, so the line starts under the name.
export function tooltipDetail(text: string): string {
	return (
		`<div style="margin: 4px 0 0 16px;line-height:1;color:${TOOLTIP_MUTED}">` +
		`${escapeHtml(text)}</div>`
	);
}

// `iconUrl` puts a 14px image before the text, sized to the 12px tooltip
// line: the Economy rail heads a city's tip with its family crest.
export function tooltipHeading(
	text: string,
	color?: string,
	iconUrl?: string | null,
): string {
	const tone = color != null ? `;color:${escapeHtml(color)}` : "";
	const icon =
		iconUrl != null
			? `<img src="${escapeHtml(iconUrl)}" alt="" style="display:inline;width:14px;height:14px;vertical-align:-2px;margin-right:3px"/>`
			: "";
	return `<div style="font-weight:700${tone}">${icon}${escapeHtml(text)}</div>`;
}

/**
 * Heads a turn-axis tooltip with `Turn 45` rather than a bare `45`. On a value
 * axis the axis-trigger tooltip takes its header from the axis pointer's label
 * formatter (`getValueLabel` in
 * node_modules/echarts/lib/component/axisPointer/viewHelper.js). Spread into
 * `tooltip.axisPointer` per chart rather than set in the theme: on a category
 * axis the header is the category's name, which a theme-wide formatter would
 * replace. The label itself stays hidden, as ECharts hides a tooltip-driven
 * pointer's label by default.
 */
export const TURN_AXIS_POINTER = {
	label: {
		formatter: ({ value }: { value: unknown }): string =>
			turnLabel(Math.round(Number(value))),
	},
};

/**
 * A rich text style that draws one crest inline in a chart label or title.
 * Keyed per label, since every label carries a different image.
 */
export function crestRichStyle(url: string, size: number): object {
	return { height: size, width: size, backgroundColor: { image: url } };
}
