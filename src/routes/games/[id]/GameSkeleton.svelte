<script lang="ts">
	// A game before its load lands (#397): GameHeader's row, then the body
	// of whichever view the navigation is heading to, at its proportions and
	// with nothing from the game in it. The root layout shows it while a
	// navigation to a game is pending. It mirrors the pages beside it, so a
	// change to one of their outlines belongs here too.
	import type { RouteId } from "$app/types";
	import PageLayout from "$lib/ui/PageLayout.svelte";
	import { phoneLayout } from "$lib/ui/phone-layout.svelte";

	let { routeId }: { routeId: RouteId | null } = $props();
</script>

{#snippet header()}
	<div
		class="mb-4 flex flex-wrap items-start justify-between gap-x-3 gap-y-2 lg:grid lg:grid-cols-[1fr_auto_1fr]"
	>
		<!-- The title, then the uploader's avatar and name. -->
		<div class="flex flex-col gap-1">
			<span class="flex h-8 items-center">
				<span class="h-5 w-56 rounded bg-surface"></span>
			</span>
			<span class="flex h-5 items-center gap-2">
				<span class="h-4 w-4 rounded-full bg-surface"></span>
				<span class="h-4 w-28 rounded bg-surface"></span>
			</span>
		</div>
		<span class="h-8 w-56 rounded-lg bg-surface"></span>
		<div class="flex h-8 items-center gap-4 lg:justify-self-end">
			<span class="h-7 w-28 rounded bg-surface"></span>
			<span class="h-5 w-24 rounded bg-surface"></span>
		</div>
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
				<!-- The analyst view: GameDetailView's summary row, then the
				     section list beside the long page (GameSections). Below lg a
				     button stands in for the list, and on a phone the list of tabs
				     is the page. -->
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
					<div class="lg:flex lg:items-start lg:gap-8">
						<div class="mb-4 py-2 lg:hidden">
							<div class="h-11 rounded-lg bg-surface-raised"></div>
						</div>
						<div class="hidden w-[230px] shrink-0 flex-col gap-3.5 lg:flex">
							<div class="h-9 rounded bg-surface-sunken"></div>
							{#each Array.from({ length: 14 }, (_, i) => i) as i (i)}
								<div class="h-5 w-32 rounded bg-surface"></div>
							{/each}
						</div>
						<div class="min-w-0 lg:flex-1">
							<div class="mb-3 h-7 w-32 rounded bg-surface"></div>
							<div class="h-[400px] rounded-lg bg-surface"></div>
						</div>
					</div>
				{/if}
			{/if}
		</PageLayout>
	</div>
{/if}
