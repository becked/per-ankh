<script lang="ts">
	// A game before its load lands (#397): GameHeader's two rows, then the body
	// of whichever view the navigation is heading to, at its proportions and
	// with nothing from the game in it. The root layout shows it while a
	// navigation to a game is pending. It mirrors the pages beside it, so a
	// change to one of their outlines belongs here too.
	import type { RouteId } from "$app/types";
	import TabBarSkeleton from "$lib/ui/TabBarSkeleton.svelte";
	import PageLayout from "$lib/ui/PageLayout.svelte";
	import { phoneLayout } from "$lib/ui/phone-layout.svelte";

	let { routeId }: { routeId: RouteId | null } = $props();
</script>

{#snippet header()}
	<div class="mb-4 flex flex-col gap-2">
		<div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
			<!-- The title, then the uploader's avatar and name. -->
			<div class="flex flex-col gap-1">
				<span class="flex h-7 items-center">
					<span class="h-5 w-56 rounded bg-surface"></span>
				</span>
				<span class="flex h-5 items-center gap-2">
					<span class="h-5 w-5 rounded-full bg-surface"></span>
					<span class="h-4 w-28 rounded bg-surface"></span>
				</span>
			</div>
			<div class="flex items-center gap-4">
				<span class="h-7 w-28 rounded bg-surface"></span>
				<!-- The save date, in its column that holds the tournament badge's
				     line too. -->
				<span class="flex h-11 items-center">
					<span class="h-5 w-24 rounded bg-surface"></span>
				</span>
			</div>
		</div>
		<span class="mx-auto h-8 w-56 rounded-lg bg-surface"></span>
	</div>
{/snippet}

{#if routeId === "/games/[id]/map"}
	<!-- The map view: the header in its own padded strip, the map filling the
	     rest on the sprite-map backdrop. -->
	<div class="px-4 pt-4">
		<PageLayout track="full">
			{@render header()}
		</PageLayout>
	</div>
	<div class="min-h-0 flex-1 bg-surface-deep"></div>
{:else}
	<div class="flex-1 overflow-hidden px-4 pb-8 pt-4">
		<PageLayout track="full">
			{@render header()}
			{#if routeId === "/games/[id]/screenshots"}
				{#each Array.from({ length: 2 }, (_, i) => i) as i (i)}
					<div class="mb-4 h-80 rounded-lg bg-surface"></div>
				{/each}
			{:else}
				<!-- The analyst view: GameDetailView's summary row, then its tab
				     bar and the tab pane's minimum height, or on a phone the list
				     of tabs. -->
				<div class="mb-6 rounded-lg bg-surface p-4">
					<div class="grid grid-cols-2 gap-3 lg:grid-cols-5">
						{#each Array.from({ length: 5 }, (_, i) => i) as i (i)}
							<div class="h-[72px] rounded-lg bg-surface-raised"></div>
						{/each}
					</div>
				</div>
				{#if phoneLayout.current}
					<div
						class="divide-y divide-black overflow-hidden rounded-lg bg-surface"
					>
						{#each Array.from({ length: 14 }, (_, i) => i) as i (i)}
							<div class="h-11"></div>
						{/each}
					</div>
				{:else}
					<TabBarSkeleton />
					<div class="h-[400px] rounded-lg bg-surface"></div>
				{/if}
			{/if}
		</PageLayout>
	</div>
{/if}
