<script lang="ts">
	import { page } from "$app/state";
	import PageLayout from "$lib/ui/PageLayout.svelte";
	import PanelSkeleton from "$lib/ui/PanelSkeleton.svelte";
</script>

<!--
	/games before its load lands (#397): the featured band, then the Games panel
	with its row of controls over two columns of cards. It mirrors +page.svelte
	and $lib/games/FeaturedGameBand.svelte, so a change to their outline belongs
	here too.
-->
<div class="flex-1 overflow-hidden px-4 pb-8 pt-4">
	<PageLayout track="full">
		<div class="mb-4 h-64 rounded-lg bg-surface"></div>
		<PanelSkeleton>
			<div class="mb-3 flex flex-wrap items-center gap-2">
				{#if page.data.user}
					<span class="h-8 w-48 rounded-lg bg-surface-raised"></span>
				{/if}
				<span class="h-8 min-w-56 flex-1 rounded bg-surface-raised"></span>
				<span class="ml-auto h-8 w-28 rounded bg-surface-raised"></span>
				<span class="h-8 w-28 rounded bg-surface-raised"></span>
				<span class="h-8 w-28 rounded bg-surface-raised"></span>
				<span class="h-8 w-28 rounded bg-surface-raised"></span>
				<span class="h-8 w-28 rounded bg-surface-raised"></span>
			</div>
			<div class="grid grid-cols-1 gap-3 lg:grid-cols-2">
				{#each Array.from({ length: 4 }, (_, i) => i) as i (i)}
					<div class="h-56 rounded-lg bg-surface-raised"></div>
				{/each}
			</div>
		</PanelSkeleton>
	</PageLayout>
</div>
