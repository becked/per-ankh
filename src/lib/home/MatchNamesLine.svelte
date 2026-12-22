<script lang="ts">
	// The "A v B" line of a match row in the featured tile's insets: both sides
	// in seat order, with the winner marked once the match is decided. One
	// component, because the insets sit side by side in boxes of the same fixed
	// height and their rows have to keep the same shape.
	import type { TournamentMatch } from "$lib/api-cloud";
	import {
		matchSlotAvatarUrl,
		matchSlotDisplayName,
		matchSlotOutcome,
	} from "$lib/tournament/match-occupant";
	import PlayerAvatar from "$lib/tournament/PlayerAvatar.svelte";
	import type { SlotMaps } from "$lib/tournament/slot-identity";

	let {
		match,
		slots,
		unnamed,
	}: {
		match: TournamentMatch;
		slots: SlotMaps;
		// What a side with no name reads as.
		unnamed: string;
	} = $props();
</script>

{#snippet side(s: "a" | "b")}
	<PlayerAvatar
		avatarUrl={matchSlotAvatarUrl(match, s, slots.avatars)}
		size={14}
	/>
	<span
		class="min-w-0 truncate {matchSlotOutcome(match, s) === 'won'
			? 'font-bold text-orange'
			: 'text-tan'}"
		>{matchSlotDisplayName(match, s, slots.labels) ?? unnamed}</span
	>
{/snippet}

<div class="flex items-center gap-1">
	{@render side("a")}
	<span class="shrink-0 text-gray-400">v</span>
	{@render side("b")}
</div>
