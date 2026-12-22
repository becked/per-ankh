<script lang="ts">
	// The featured tournament's leaders, as an inset of the home hero panel.
	//
	// The rows are the Swiss ranking until the championship, then the bracket's
	// (rankChampionship). The Swiss one is `combined_qualifier_ranking` rather
	// than the per-division standings: it spans both divisions in
	// seeding-cascade order, and the divisions' own names ("The New World
	// (Americas)", "The Old World (Europe, Africa, Asia, Oceania)") are far too
	// long to head two columns in half a hero tile.
	//
	// The rows aren't profile links the way the standings table's are, because
	// the whole tile is one link to the tournament and a link can't contain
	// another.
	import type { CombinedQualifier } from "$lib/api-cloud";
	import PlayerAvatar from "$lib/tournament/PlayerAvatar.svelte";

	type StandingsRow = Pick<
		CombinedQualifier,
		"slot_id" | "rank" | "display_name" | "avatar_url" | "wins" | "losses"
	>;

	let { rows }: { rows: StandingsRow[] } = $props();
</script>

{#if rows.length > 0}
	<ol class="flex flex-col gap-0.5">
		{#each rows as row (row.slot_id)}
			<li class="flex items-center gap-1.5 text-[11px]">
				<span class="w-4 shrink-0 text-right font-bold text-gray-400"
					>{row.rank}</span
				>
				<PlayerAvatar avatarUrl={row.avatar_url} size={16} />
				<span class="min-w-0 flex-1 truncate text-tan"
					>{row.display_name || "Unclaimed"}</span
				>
				<span class="shrink-0 font-bold text-bright"
					>{row.wins}&ndash;{row.losses}</span
				>
			</li>
		{/each}
	</ol>
{:else}
	<p class="text-[11px] text-tan opacity-70">
		Standings open when play begins.
	</p>
{/if}
