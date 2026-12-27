<script lang="ts">
	// A TAB_BAR_CLASS bar before its tabs land, for the route skeletons (#397):
	// the same tray with blank chips at a trigger's height.
	import { SUNKEN_TRAY_CLASS, TAB_BAR_CLASS } from "$lib/ui/classes";

	let {
		leadingRow = false,
	}: {
		/** Game detail's centred bar, whose Find row sits above its tabs. */
		leadingRow?: boolean;
	} = $props();
</script>

{#snippet chips()}
	{#each Array.from({ length: 12 }, (_, i) => i) as i (i)}
		<span class="h-8 w-20 shrink-0 rounded bg-surface"></span>
	{/each}
{/snippet}

{#if leadingRow}
	<div class="{SUNKEN_TRAY_CLASS} mx-auto">
		<div class="flex flex-col gap-1">
			<span class="h-8 rounded bg-surface"></span>
			<div class="flex flex-wrap gap-1">{@render chips()}</div>
		</div>
	</div>
{:else}
	<div class={TAB_BAR_CLASS}>{@render chips()}</div>
{/if}
