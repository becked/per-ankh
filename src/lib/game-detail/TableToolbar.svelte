<script lang="ts">
	// The controls above a data-tab table: a search field, the caller's filter
	// dropdown(s), a chip per active filter, and the row count.
	import type { Snippet } from "svelte";
	import SearchInput from "$lib/SearchInput.svelte";

	let {
		search = $bindable(""),
		count,
		chips = [],
		filters,
	}: {
		search?: string;
		count: string;
		// Pre-formatted labels for the active-filter chips.
		chips?: string[];
		// The filter dropdown(s) for this table.
		filters?: Snippet;
	} = $props();
</script>

<div class="mb-3 flex flex-wrap items-center gap-2">
	<SearchInput
		bind:value={search}
		placeholder=""
		variant="dark"
		class="w-56 max-sm:w-full"
	/>
	<!-- The triggers fill their column, so the grid sets their width. -->
	<div
		class="grid auto-cols-[10rem] grid-flow-col gap-2 max-sm:w-full max-sm:auto-cols-fr"
	>
		{@render filters?.()}
	</div>
	{#each chips as chip (chip)}
		<span class="rounded bg-surface-raised px-2 py-1 text-xs text-tan">
			{chip}
		</span>
	{/each}
	<p class="ml-auto text-xs text-tan opacity-70">{count}</p>
</div>
