<script lang="ts">
	// The featured tournament's leaders, one half of its home panel.
	//
	// The rows are the Swiss ranking until the championship, then the bracket's
	// (rankChampionship), because the Swiss one stops changing at the
	// transition. The Swiss one is `combined_qualifier_ranking` rather than the
	// per-division standings: it spans both divisions in seeding-cascade order.
	// During setup there is no ranking to show, and the list says so.
	import type {
		BracketResponse,
		StandingsResponse,
		TournamentDetail,
	} from "$lib/api-cloud";
	import { HOME_RANK_ROW } from "$lib/home/row-classes";
	import ProfileLink from "$lib/ProfileLink.svelte";
	import { rankChampionship } from "$lib/tournament/championship-progress";
	import PlayerAvatar from "$lib/tournament/PlayerAvatar.svelte";
	import type { SlotMaps } from "$lib/tournament/slot-identity";
	import { COARSE_TAP_TARGET } from "$lib/ui/classes";

	let {
		tournament,
		standings,
		bracket,
		slots,
	}: {
		tournament: TournamentDetail;
		standings: StandingsResponse;
		bracket: BracketResponse;
		slots: SlotMaps;
	} = $props();

	const STANDINGS_ROWS = 8;

	const inChampionship = $derived(
		tournament.status === "championship" || tournament.status === "complete",
	);
	const leaders = $derived(
		(inChampionship
			? rankChampionship(bracket)
			: (standings.combined_qualifier_ranking ?? [])
		).slice(0, STANDINGS_ROWS),
	);
</script>

<div class="min-w-0">
	<h3 class="mb-3 text-base font-bold text-tan">Standings</h3>
	{#if leaders.length > 0}
		<ol class="flex flex-col gap-1.5">
			{#each leaders as row (row.slot_id)}
				<li class="{HOME_RANK_ROW} border-transparent">
					<span class="w-4 shrink-0 text-right font-bold text-gray-400"
						>{row.rank}</span
					>
					<PlayerAvatar avatarUrl={row.avatar_url} size={20} />
					<!-- The wrapper holds the row's layout, since an unclaimed seat has
					     no link around its name. -->
					<span class="min-w-0 flex-1 truncate font-semibold text-gray-200">
						<ProfileLink
							userId={slots.userIds[row.slot_id] ?? null}
							slug={slots.slugs[row.slot_id]}
							class="hover:text-orange {COARSE_TAP_TARGET}"
						>
							{row.display_name || "Unclaimed"}
						</ProfileLink>
					</span>
					<span class="shrink-0 font-bold text-bright"
						>{row.wins}&ndash;{row.losses}</span
					>
				</li>
			{/each}
		</ol>
	{:else}
		<p class="text-sm text-tan opacity-70">Standings open when play begins.</p>
	{/if}
</div>
