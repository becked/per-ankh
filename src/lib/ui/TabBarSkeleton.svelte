<script lang="ts">
	// A TAB_BAR_CLASS bar before its tabs land, for the route skeletons (#397):
	// the same tray with blank chips at a trigger's height.
	import { TAB_BAR_CLASS } from "$lib/ui/classes";
</script>

<div class={TAB_BAR_CLASS}>
	{#each Array.from({ length: 12 }, (_, i) => i) as i (i)}
		<span class="h-8 w-20 shrink-0 rounded bg-surface"></span>
	{/each}
</div>
