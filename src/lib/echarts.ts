/**
 * The ECharts build we ship.
 *
 * `import * as echarts from "echarts"` pulls every series type and both
 * renderers — ~1.1 MB raw, evaluated during hydration wherever a chart lives,
 * including the landing page. This module registers only the pieces we use and
 * is the one place that imports ECharts for its runtime.
 *
 * Nothing imports it statically: it arrives as its own chunk when a chart
 * mounts, through the slot in `echarts-deferred.svelte.ts` that `Chart.svelte`
 * reads. Importing a value from here anywhere else puts the library back in
 * that importer's route chunk — `import type` is what the other consumers use.
 *
 * `ChartOption` is composed from exactly the registered set. Build options
 * against it, never `EChartsOption` from the `echarts` barrel: the barrel type
 * describes every series ECharts ships, so it accepts what this build can't
 * draw — and an unregistered feature renders a blank chart rather than throwing.
 *
 * The guard is partial. An unregistered `series.type` is a type error, but an
 * unregistered *component* key (`dataZoom`, `visualMap`, `toolbox`, …) still
 * type-checks: ComposeOption's base carries an index signature, so excess
 * property checking never fires on it. Reaching for a component means checking
 * it is registered below.
 *
 * Adding a chart type means adding it in both lists below, together.
 */
import { registerTheme, use } from "echarts/core";
import {
	BarChart,
	CustomChart,
	LineChart,
	PieChart,
	ScatterChart,
} from "echarts/charts";
import {
	AxisPointerComponent,
	CalendarComponent,
	GridComponent,
	LegendComponent,
	MarkAreaComponent,
	MarkLineComponent,
	TitleComponent,
	TooltipComponent,
} from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";

import { TOOLTIP_BORDER, TOOLTIP_SURFACE, TOOLTIP_TEXT } from "$lib/config";
import { formatInteger } from "$lib/utils/formatting";

import type { ComposeOption } from "echarts/core";
import type {
	BarSeriesOption,
	CustomSeriesOption,
	LineSeriesOption,
	PieSeriesOption,
	ScatterSeriesOption,
} from "echarts/charts";
import type {
	AxisPointerComponentOption,
	CalendarComponentOption,
	GridComponentOption,
	LegendComponentOption,
	MarkAreaComponentOption,
	MarkLineComponentOption,
	TitleComponentOption,
	TooltipComponentOption,
} from "echarts/components";

// AxisPointerComponent is auto-installed by both the tooltip and grid installs,
// but `tooltip.axisPointer` is configured directly at ~13 sites — registered
// explicitly so it doesn't silently depend on another component staying.
use([
	BarChart,
	CustomChart,
	LineChart,
	PieChart,
	ScatterChart,
	AxisPointerComponent,
	CalendarComponent,
	GridComponent,
	LegendComponent,
	MarkAreaComponent,
	MarkLineComponent,
	TitleComponent,
	TooltipComponent,
	// Canvas only — nothing requests the SVG renderer.
	CanvasRenderer,
]);

// ECharts' default axis-label color is a grey that's hard to read on our dark
// background, so default every axis's labels to white. The rest of the styling
// comes from CHART_THEME spread into each option, bar the tooltip below.
//
// Registered here, beside the `use` above, rather than in Chart.svelte: the
// theme has to be registered before the first `init`, and the two calls are on
// opposite sides of the deferred-chunk boundary if Chart.svelte owns this one
// — a chart would paint unthemed on the first mount of a page.
const AXIS_LABEL = { axisLabel: { color: "#FFFFFF" } };
registerTheme("perankh", {
	categoryAxis: AXIS_LABEL,
	valueAxis: AXIS_LABEL,
	logAxis: AXIS_LABEL,
	timeAxis: AXIS_LABEL,
	// The tooltip is the one surface CHART_THEME can't carry: a chart that
	// writes its own `tooltip` object replaces the spread wholesale, and the
	// oldest, most-looked-at plots (Military Power, the yield bands) all do.
	// Theme values instead merge *under* the option — `mergeDefaultAndTheme`
	// runs `merge(option, theme)` with no overwrite flag
	// (node_modules/echarts/lib/model/Component.js) — so these fill in only
	// the keys a call site left unset, reaching every chart either way.
	//
	// The three keys move together. ECharts' default text shade is a mid
	// grey picked to read on its own white box, so a dark background without
	// it is grey on near-black. The border needs its key too.
	// `TooltipHTMLContent.show` writes `border-color` after the rest of the
	// box style, and `TooltipView._getNearestPoint` picks that color. Without
	// `borderColor`, an axis-trigger tooltip gets the light grey
	// `defaultBorderColor`, and an item-trigger tooltip (the pie, the
	// calendar) gets the hovered item's series color.
	//
	// The weight and size give every tooltip row one style. ECharts' default
	// rows pair a 12px weight-400 name with a 14px weight-900 value
	// (`getTooltipTextStyle`, node_modules/echarts/lib/component/tooltip/
	// tooltipMarkup.js). A set `fontWeight` or `fontSize` replaces both, and
	// the header's too. The size is also the box's own font, so a formatter
	// that writes its own HTML renders at the same 12px. Bold is left to the
	// headings those formatters write.
	//
	// `confine` keeps the box inside the chart. Unconfined, ECharts places a
	// tooltip 20px right of the pointer and, when that overflows the chart,
	// flips it to the pointer's left with no floor at zero
	// (`refixTooltipPosition`,
	// node_modules/echarts/lib/component/tooltip/TooltipView.js), so any
	// tooltip wider than the pointer's distance from the chart's left edge
	// runs off it — and off the screen when the chart sits near the window's
	// edge. The Economy tab's GDP ledger is wide enough to do it mid-chart.
	//
	// `valueFormatter` is the number format for every chart that leaves its
	// rows to ECharts. Left alone, those rows print a value as it arrives,
	// separators added (`makeValueReadable`, node_modules/echarts/lib/util/
	// format.js), so a running sum prints its floating-point error and an
	// even-count median prints its half. ECharts 6 runs this for default rows
	// (`TooltipView`, node_modules/echarts/lib/component/tooltip/
	// TooltipView.js), and `merge` copies a function into the option the same
	// way as the keys above. A formatter function writes its own text and
	// never calls it.
	tooltip: {
		backgroundColor: TOOLTIP_SURFACE,
		borderColor: TOOLTIP_BORDER,
		textStyle: { color: TOOLTIP_TEXT, fontWeight: 400, fontSize: 12 },
		confine: true,
		valueFormatter: (value: unknown): string => {
			if (typeof value === "number") return formatInteger(value);
			if (value == null) return formatInteger(null);
			return String(value);
		},
	},
});

export { init } from "echarts/core";
export type { ECharts, ECElementEvent } from "echarts/core";
export type { LineSeriesOption } from "echarts/charts";

export type ChartOption = ComposeOption<
	| BarSeriesOption
	| CustomSeriesOption
	| LineSeriesOption
	| PieSeriesOption
	| ScatterSeriesOption
	| AxisPointerComponentOption
	| CalendarComponentOption
	| GridComponentOption
	| LegendComponentOption
	| MarkAreaComponentOption
	| MarkLineComponentOption
	| TitleComponentOption
	| TooltipComponentOption
>;
