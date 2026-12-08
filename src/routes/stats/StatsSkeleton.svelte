<script lang="ts">
	// /stats or /stats/explore before its load lands (#397): StatsHeader's title
	// and view tabs, then the body of whichever of the two views the navigation
	// is heading to, at their proportions and with nothing from the bundle or the
	// query in it. The root layout shows it while a navigation to either view is
	// pending. It mirrors +page.svelte and explore/+page.svelte, so a change to
	// one of their outlines belongs here too.
	import type { RouteId } from "$app/types";
	import PageLayout from "$lib/ui/PageLayout.svelte";
	import PanelSkeleton from "$lib/ui/PanelSkeleton.svelte";
	import TabBarSkeleton from "$lib/ui/TabBarSkeleton.svelte";

	let { routeId }: { routeId: RouteId | null } = $props();

	const explore = $derived(routeId === "/stats/explore");
</script>

<div class="flex-1 overflow-hidden px-4 pb-8 pt-4">
	<PageLayout track="full">
		<div class="mb-4 flex flex-col gap-2">
			<span class="h-8 w-48 rounded bg-surface"></span>
			<span class="mx-auto h-8 w-48 rounded-lg bg-surface"></span>
		</div>

		{#if explore}
			<!-- Explore: the Question and Query panels beside Results, whose frame
		     and footer reserve set that panel's height. -->
			<div
				class="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:@wide/page:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)]"
			>
				<div class="flex flex-col gap-4 @wide/page:contents">
					<PanelSkeleton class="@wide/page:self-start">
						<div class="h-24 rounded-lg bg-surface-deep"></div>
					</PanelSkeleton>
					<PanelSkeleton>
						<div class="flex flex-col gap-3">
							{#each Array.from({ length: 5 }, (_, i) => i) as i (i)}
								<div class="h-14 rounded-lg bg-surface-deep"></div>
							{/each}
							<span class="h-7"></span>
						</div>
					</PanelSkeleton>
				</div>
				<PanelSkeleton class="flex flex-col">
					<div class="min-h-[16rem] flex-1 rounded-lg bg-surface-deep"></div>
					<div class="mt-3 h-7"></div>
				</PanelSkeleton>
			</div>
		{:else}
			<!-- Charts: StatsView's category bar, the facet row StatsView puts under
		     it, and two chart frames. -->
			<div>
				<TabBarSkeleton />
				<div class="mb-4 flex justify-end gap-2">
					{#each Array.from({ length: 3 }, (_, i) => i) as i (i)}
						<span class="h-7 w-28 rounded bg-surface"></span>
					{/each}
				</div>
				<div class="px-4 pb-4">
					{#each Array.from({ length: 2 }, (_, i) => i) as i (i)}
						<div class="mb-6 h-[400px] rounded-lg bg-surface-raised"></div>
					{/each}
				</div>
			</div>
		{/if}
	</PageLayout>
</div>
