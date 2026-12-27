<script lang="ts">
	import { afterNavigate, goto } from "$app/navigation";
	import { resolve } from "$app/paths";
	import { page } from "$app/state";
	import type { PageData } from "./$types";
	import { GameDetailView } from "$lib/game-detail";
	import GameHeader from "$lib/game-detail/GameHeader.svelte";
	import PageLayout from "$lib/ui/PageLayout.svelte";

	let { data }: { data: PageData } = $props();
	const game = $derived(data.game);
	const gameId = $derived(page.params.id ?? "");

	// Links to the old Map tab (/games/[id]#map) land on the map view, replacing
	// the entry rather than adding one. The view isn't mounted while the hash is
	// #map: goto is async, and until it lands the view's own effect would drop
	// the hash for one that names a section. page.url.hash reads "" during SSR.
	const isMapHash = $derived(page.url.hash === "#map");
	$effect(() => {
		if (isMapHash) {
			goto(resolve("/games/[id]/map", { id: gameId }), { replaceState: true });
		}
	});

	// A link from one game to another keeps this page mounted, so its scroller
	// would hold the last game's position. A jump to the section the link names
	// is still being held here, so it moves the page on from the top.
	let scroller = $state<HTMLElement | null>(null);
	afterNavigate(({ from, to }) => {
		if (scroller && from && from.params?.id !== to?.params?.id) {
			scroller.scrollTop = 0;
		}
	});
</script>

<!-- GameSkeleton (./GameSkeleton.svelte) draws this page while a navigation to
     a game's analysis view is pending. Update it when this layout changes. -->
<div class="flex flex-1 overflow-hidden">
	<main class="isolate flex flex-1 flex-col overflow-hidden">
		<div bind:this={scroller} class="flex-1 overflow-y-auto px-4 pb-8 pt-4">
			<PageLayout track="full">
				<GameHeader
					{game}
					isOwner={data.isOwner}
					collections={data.collections}
					tournamentLink={data.tournamentLink}
					challengeLink={data.challengeLink}
				/>
				{#if !isMapHash}
					<GameDetailView {game} />
				{/if}
			</PageLayout>
		</div>
	</main>
</div>
