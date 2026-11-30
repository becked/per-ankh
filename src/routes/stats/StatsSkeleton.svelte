<script lang="ts">
	// /stats or /stats/explore before its load lands (#397): StatsHeader's title
	// row and view tabs, then the body of whichever of the two views the
	// navigation is heading to, at their proportions and with nothing from the
	// bundle or the query in it. The root layout shows it while a navigation to
	// either view is pending. It mirrors +page.svelte and explore/+page.svelte,
	// so a change to one of their outlines belongs here too.
	import type { RouteId } from "$app/types";

	let { routeId }: { routeId: RouteId | null } = $props();

	const explore = $derived(routeId === "/stats/explore");
</script>

<div class="flex-1 overflow-hidden px-4 pb-8 pt-4">
	<div class="mx-auto mb-4 flex max-w-screen-2xl flex-col gap-2">
		<div class="flex flex-wrap items-center justify-between gap-3">
			<span class="h-8 w-48 rounded bg-surface"></span>
			<!-- Charts' facet row. Explore passes StatsHeader no controls. -->
			{#if !explore}
				<div class="flex flex-wrap items-center gap-2">
					{#each Array.from({ length: 3 }, (_, i) => i) as i (i)}
						<span class="h-7 w-28 rounded bg-surface"></span>
					{/each}
				</div>
			{/if}
		</div>
		<span class="mx-auto h-8 w-48 rounded-lg bg-surface"></span>
	</div>

	{#if explore}
		<!-- Explore: the Question and Query panels beside Results, whose frame
		     and footer reserve set that panel's height. -->
		<div
			class="mx-auto grid max-w-screen-2xl grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]"
		>
			<div class="flex flex-col gap-4">
				<div class="rounded-lg bg-surface p-3">
					<span class="mb-3 block h-4 w-32 rounded bg-surface-raised"></span>
					<div class="h-24 rounded-lg bg-surface-deep"></div>
				</div>
				<div class="rounded-lg bg-surface p-3">
					<span class="mb-3 block h-4 w-32 rounded bg-surface-raised"></span>
					<div class="flex flex-col gap-3">
						{#each Array.from({ length: 5 }, (_, i) => i) as i (i)}
							<div class="h-14 rounded-lg bg-surface-deep"></div>
						{/each}
						<span class="h-7"></span>
					</div>
				</div>
			</div>
			<div class="flex flex-col rounded-lg bg-surface p-3">
				<span class="mb-3 block h-4 w-32 rounded bg-surface-raised"></span>
				<div class="min-h-[16rem] flex-1 rounded-lg bg-surface-deep"></div>
				<div class="mt-3 h-7"></div>
			</div>
		</div>
	{:else}
		<!-- Charts: StatsView's category bar over two chart frames. -->
		<div class="mx-auto max-w-screen-2xl">
			<div
				class="mb-4 flex w-fit flex-wrap items-center gap-1 rounded-lg border border-surface bg-surface-sunken p-2 shadow-lg"
			>
				{#each Array.from({ length: 12 }, (_, i) => i) as i (i)}
					<span class="h-8 w-20 rounded bg-surface"></span>
				{/each}
			</div>
			<div class="px-4 pb-4">
				{#each Array.from({ length: 2 }, (_, i) => i) as i (i)}
					<div class="mb-6 h-[400px] rounded-lg bg-surface-raised"></div>
				{/each}
			</div>
		</div>
	{/if}
</div>
