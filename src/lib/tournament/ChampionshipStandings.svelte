<script lang="ts">
	// Progress table for the championship bracket — the Standings view paired with
	// ChampionshipBracketTree. Rows are the bracket seeds in seed order; the Round
	// column reports where each participant currently stands in the knockout.
	import type { BracketResponse } from "$lib/api-cloud";
	import ProfileLink from "$lib/ProfileLink.svelte";
	import { COARSE_TAP_TARGET } from "$lib/ui/classes";
	import { championshipStandings } from "./championship-progress";
	import PlayerAvatar from "./PlayerAvatar.svelte";

	let {
		bracket,
		// Champion is only awarded once the tournament is complete; mid-bracket
		// the winner of the latest round is still advancing, not the champion.
		isComplete,
	}: { bracket: BracketResponse; isComplete: boolean } = $props();

	interface Row {
		slot_id: string;
		seed: number | null;
		name: string;
		// The account holding the seat, or null for an unclaimed slot.
		userId: string | null;
		// That account's profile slug; null when it has none.
		slug: string | null;
		avatarUrl: string | null;
		round: string;
		eliminated: boolean;
		isChampion: boolean;
	}

	const rows = $derived(
		championshipStandings(bracket.slots, bracket.rounds, isComplete).map(
			({ slot: s, round, eliminated, isChampion }): Row => ({
				slot_id: s.slot_id,
				seed: s.championship_seed,
				name: s.display_name ?? `seed ${s.championship_seed ?? "?"}`,
				userId: s.user_id,
				slug: s.slug,
				avatarUrl: s.avatar_url,
				round: isChampion
					? "Champion"
					: eliminated
						? `Eliminated R${round}`
						: String(round),
				eliminated,
				isChampion,
			}),
		),
	);
</script>

<section
	class="mx-auto mb-2 w-fit rounded-lg p-3"
	style="background-color: rgb(var(--color-surface-raised));"
>
	{#if rows.length === 0}
		<p class="text-xs text-tan opacity-70">No participants yet.</p>
	{:else}
		<table class="text-xs text-tan">
			<thead>
				<tr class="border-b border-black">
					<th class="px-4 py-1 text-center" title="Championship seed">Seed</th>
					<th class="px-4 py-1 text-left">Player</th>
					<th class="px-4 py-1 text-center">Round</th>
				</tr>
			</thead>
			<tbody>
				{#each rows as r (r.slot_id)}
					<tr
						class="border-b border-black border-opacity-30 last:border-0"
						class:opacity-60={r.eliminated}
					>
						<td class="px-4 py-1 text-center font-mono">{r.seed ?? "—"}</td>
						<td class="px-4 py-1">
							<span class="flex items-center gap-1">
								<ProfileLink
									userId={r.userId}
									slug={r.slug}
									class="flex min-w-0 items-center gap-1 hover:underline {COARSE_TAP_TARGET}"
								>
									<PlayerAvatar avatarUrl={r.avatarUrl} size={15} />
									<span>{r.name}</span>
								</ProfileLink>
							</span>
						</td>
						<td
							class="px-4 py-1 text-center"
							class:font-semibold={r.isChampion}
						>
							{r.round}
						</td>
					</tr>
				{/each}
			</tbody>
		</table>
	{/if}
</section>
