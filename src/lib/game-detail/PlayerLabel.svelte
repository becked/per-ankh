<script lang="ts">
	// A player's crest and label in their colour, such as the heading of a
	// nation's bar list.
	import { nationName } from "$lib/utils/formatting";
	import SpriteIcon from "./SpriteIcon.svelte";
	import type { DetailPlayer } from "./helpers";

	let {
		player,
		class: className = "",
	}: {
		player: Pick<DetailPlayer, "nation" | "label" | "color">;
		class?: string;
	} = $props();
</script>

<span class="flex min-w-0 items-center gap-2 {className}">
	{#if player.nation}
		<SpriteIcon
			category="crests"
			value={player.nation}
			size={16}
			alt={nationName(player.nation)}
		/>
	{/if}
	<span class="truncate" style="color: {player.color};">{player.label}</span>
</span>
