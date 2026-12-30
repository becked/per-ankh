<script lang="ts">
	// The thin line across a bar that shows a rate's 95% range. Both ends are 0 to
	// 1, and the parent is the bar's positioned plot area.
	let { low, high }: { low: number; high: number } = $props();
</script>

<span
	class="absolute top-1/2 flex h-2 -translate-y-1/2 items-center border-x border-bright/80"
	style="left: {low * 100}%; width: {(high - low) * 100}%;"
>
	<span class="h-px w-full bg-bright/80"></span>
</span>
