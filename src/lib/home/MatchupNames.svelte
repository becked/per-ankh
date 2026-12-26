<script lang="ts">
	// The two players of a match, each with their avatar, for one line of text
	// on home. The parent is the flex row that sets the gap, size and weight.
	import type { TournamentMatch } from "$lib/api-cloud";
	import {
		matchSlotAvatarUrl,
		matchSlotDisplayName,
	} from "$lib/tournament/match-occupant";
	import PlayerAvatar from "$lib/tournament/PlayerAvatar.svelte";
	import type { SlotMaps } from "$lib/tournament/slot-identity";

	let { match, slots }: { match: TournamentMatch; slots: SlotMaps } = $props();
</script>

{#snippet player(side: "a" | "b")}
	<span class="flex min-w-0 items-center gap-1">
		<PlayerAvatar
			avatarUrl={matchSlotAvatarUrl(match, side, slots.avatars)}
			size={12}
		/>
		<span class="truncate"
			>{matchSlotDisplayName(match, side, slots.labels) ?? "TBD"}</span
		>
	</span>
{/snippet}

{@render player("a")}
<span class="shrink-0 text-xs font-semibold text-tan">vs</span>
{@render player("b")}
