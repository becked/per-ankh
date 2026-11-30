<script lang="ts">
	// A game before its load lands (#397): GameHeader's two rows, then the body
	// of whichever of the three views the navigation is heading to, at their
	// proportions and with nothing from the game in it. The root layout shows it
	// while a navigation to a game is pending. It mirrors the three pages beside
	// it, so a change to one of their outlines belongs here too.
	import type { RouteId } from "$app/types";

	let { routeId }: { routeId: RouteId | null } = $props();
</script>

{#snippet header()}
	<div class="mb-4 flex flex-col gap-2">
		<div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
			<span class="h-5 w-72 rounded bg-surface"></span>
			<div class="flex items-center gap-4">
				<span class="h-7 w-28 rounded bg-surface"></span>
				<span class="h-5 w-24 rounded bg-surface"></span>
			</div>
		</div>
		<span class="mx-auto h-8 w-56 rounded-lg bg-surface"></span>
	</div>
{/snippet}

{#if routeId === "/games/[id]/map"}
	<!-- The map view: the header in its own padded strip, the map filling the
	     rest on the sprite-map backdrop. -->
	<div class="px-4 pt-4">
		<div class="mx-auto max-w-screen-2xl">
			{@render header()}
		</div>
	</div>
	<div class="min-h-0 flex-1 bg-surface-deep"></div>
{:else}
	<div class="flex-1 overflow-hidden px-4 pb-8 pt-4">
		<div class="mx-auto max-w-screen-2xl">
			{@render header()}
			{#if routeId === "/games/[id]/screenshots"}
				{#each Array.from({ length: 2 }, (_, i) => i) as i (i)}
					<div class="mb-4 h-80 rounded-lg bg-surface"></div>
				{/each}
			{:else}
				<!-- The analyst view: GameDetailView's summary row, its tab bar,
				     and the tab pane's minimum height. -->
				<div class="mb-6 rounded-lg bg-surface p-4">
					<div class="grid grid-cols-2 gap-3 lg:grid-cols-5">
						{#each Array.from({ length: 5 }, (_, i) => i) as i (i)}
							<div class="h-[72px] rounded-lg bg-surface-raised"></div>
						{/each}
					</div>
				</div>
				<div
					class="mb-4 flex w-fit flex-wrap items-center gap-1 rounded-lg border border-surface bg-surface-sunken p-2 shadow-lg"
				>
					{#each Array.from({ length: 12 }, (_, i) => i) as i (i)}
						<span class="h-8 w-20 rounded bg-surface"></span>
					{/each}
				</div>
				<div class="h-[400px] rounded-lg bg-surface"></div>
			{/if}
		</div>
	</div>
{/if}
