<script lang="ts">
	// /stats or /stats/explore before its load lands (#397): StatsHeader's title
	// and view tabs, then the body of whichever view the navigation is heading
	// to, at its proportions and with nothing from the bundle or the query in it.
	// The root layout shows it while a navigation to any of the views is pending.
	// It mirrors each view's +page.svelte, so a change to one of their outlines
	// belongs here too.
	import type { RouteId } from "$app/types";
	import { CHART_GRID_CLASS } from "$lib/ui/classes";
	import PageLayout from "$lib/ui/PageLayout.svelte";
	import PanelSkeleton from "$lib/ui/PanelSkeleton.svelte";
	import TabBarSkeleton from "$lib/ui/TabBarSkeleton.svelte";

	let { routeId, source }: { routeId: RouteId | null; source: string | null } =
		$props();

	const explore = $derived(routeId === "/stats/explore");
</script>

<div class="flex-1 overflow-hidden px-4 pb-8 pt-4">
	<PageLayout track="full">
		<div class="mb-4 flex flex-col gap-2">
			<span class="h-8 w-48 rounded bg-surface"></span>
			<span class="mx-auto h-8 w-48 rounded-lg bg-surface"></span>
		</div>

		{#if explore}
			<!-- Explore: the Question panel across the top, then the Query panel
		     beside Results, whose frame and footer reserve set that panel's
		     height. The example questions wrap to fewer lines as the page
		     widens, so their box has a height per breakpoint. A query in the
		     URL means the page shows no examples. -->
			<PanelSkeleton class="mb-4">
				<div class="flex flex-col gap-3">
					<div class="h-12 rounded-lg bg-surface-deep"></div>
					{#if source === null}
						<div class="h-52 rounded-lg bg-surface-deep md:h-28 lg:h-20"></div>
					{/if}
				</div>
			</PanelSkeleton>
			<div
				class="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]"
			>
				<PanelSkeleton>
					<div class="flex flex-col gap-3">
						{#each Array.from({ length: 5 }, (_, i) => i) as i (i)}
							<div class="h-14 rounded-lg bg-surface-deep"></div>
						{/each}
						<span class="h-7"></span>
					</div>
				</PanelSkeleton>
				<PanelSkeleton class="flex flex-col">
					<div class="min-h-[16rem] flex-1 rounded-lg bg-surface-deep"></div>
					<div class="mt-3 h-7"></div>
				</PanelSkeleton>
			</div>
		{:else}
			<!-- Charts: StatsView's category bar, the facet row StatsView puts under
		     it, and two chart frames in the chart grid. -->
			<div>
				<TabBarSkeleton />
				<div class="mb-4 flex justify-end gap-2">
					{#each Array.from({ length: 3 }, (_, i) => i) as i (i)}
						<span class="h-7 w-28 rounded bg-surface"></span>
					{/each}
				</div>
				<div class="{CHART_GRID_CLASS} px-4 pb-4">
					{#each Array.from({ length: 2 }, (_, i) => i) as i (i)}
						<div class="mb-6 h-[400px] rounded-lg bg-surface-raised"></div>
					{/each}
				</div>
			</div>
		{/if}
	</PageLayout>
</div>
