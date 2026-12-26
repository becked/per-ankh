<script lang="ts">
	// The newest games, the viewer's own or everyone's public ones. The switch
	// picks between lists the page already loaded and isn't in the URL.
	import { resolve } from "$app/paths";
	import type { PublicRecentGame } from "$lib/api-cloud";
	import RecentSaveCard from "$lib/RecentSaveCard.svelte";
	import Panel from "$lib/ui/Panel.svelte";
	import SegmentedSwitch from "$lib/ui/SegmentedSwitch.svelte";

	let {
		yours,
		everyone,
	}: {
		// Empty when signed out. With none, the panel shows everyone's games and
		// no switch.
		yours: PublicRecentGame[];
		everyone: PublicRecentGame[];
	} = $props();

	type GameList = "yours" | "everyone";

	const LISTS: { key: GameList; label: string }[] = [
		{ key: "yours", label: "Yours" },
		{ key: "everyone", label: "Everyone" },
	];

	const hasYours = $derived(yours.length > 0);
	let chosen = $state<GameList>("yours");
	const list = $derived(hasYours ? chosen : "everyone");
	const games = $derived(list === "yours" ? yours : everyone);
</script>

<Panel
	title="Recent games"
	link={list === "yours"
		? { label: "All your games", href: `${resolve("/games")}?list=yours` }
		: { label: "All games", href: resolve("/games") }}
>
	{#if hasYours}
		<SegmentedSwitch
			items={LISTS}
			value={list}
			onChange={(key) => (chosen = key)}
			ariaLabel="Whose games"
			borderShade="sunken"
			class="mb-3 w-fit"
		/>
	{/if}
	{#if games.length === 0}
		<p class="text-sm text-tan opacity-70">
			No public saves yet. Be the first — upload a save and toggle visibility to
			public.
		</p>
	{:else}
		<div class="grid grid-cols-1 gap-3">
			{#each games as game (game.game_id)}
				<RecentSaveCard {game} />
			{/each}
		</div>
	{/if}
</Panel>
