<script module lang="ts">
	// The column of a chart row that holds the bar. On a phone it goes on a line
	// of its own below the others.
	export const PLOT_CELL_CLASS =
		"order-last col-span-3 md:order-none md:col-span-1";

	const TICKS = [0, 0.25, 0.5, 0.75, 1];
</script>

<script lang="ts">
	// The 0% to 100% axis above and below an HTML bar chart. `rowClass` and
	// `plotClass` are the ones the chart's rows use, so the ticks line up with the
	// bars.
	import { formatPercent } from "$lib/utils/formatting";

	let { rowClass, plotClass }: { rowClass: string; plotClass: string } =
		$props();
</script>

<div class="{rowClass} text-xs" aria-hidden="true">
	<span class="hidden md:block"></span>
	<div class={PLOT_CELL_CLASS}>
		<div class="{plotClass} h-5">
			{#each TICKS as tick (tick)}
				<span class="absolute -translate-x-1/2" style="left: {tick * 100}%;"
					>{formatPercent(tick)}</span
				>
			{/each}
		</div>
	</div>
</div>
