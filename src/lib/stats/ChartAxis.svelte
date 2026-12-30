<script module lang="ts">
	// The column of a chart row that holds the bar. On a phone it goes on a line
	// of its own below the others.
	export const PLOT_CELL_CLASS =
		"order-last col-span-3 md:order-none md:col-span-1";

	export interface AxisTick {
		// The place on the axis, from 0 to 1.
		at: number;
		label: string;
	}
</script>

<script lang="ts">
	// The axis above and below an HTML bar chart, from 0% to 100% unless `ticks`
	// is given. `rowClass` and `plotClass` are the ones the chart's rows use, so
	// the ticks line up with the bars.
	import { formatPercent } from "$lib/utils/formatting";

	const PERCENT_TICKS = [0, 0.25, 0.5, 0.75, 1].map((at) => ({
		at,
		label: formatPercent(at),
	}));

	let {
		rowClass,
		plotClass,
		ticks = PERCENT_TICKS,
	}: { rowClass: string; plotClass: string; ticks?: AxisTick[] } = $props();
</script>

<div class="{rowClass} text-xs" aria-hidden="true">
	<span class="hidden md:block"></span>
	<div class={PLOT_CELL_CLASS}>
		<div class="{plotClass} h-5">
			{#each ticks as { at, label } (at)}
				<span class="absolute -translate-x-1/2" style="left: {at * 100}%;"
					>{label}</span
				>
			{/each}
		</div>
	</div>
</div>
