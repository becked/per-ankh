<script lang="ts">
	// The season: the leaderboard's top rows and, beside them when signed in, the
	// viewer's own season (YourSeason). The rows are from the same board /players
	// renders (GET /v1/stats/players over the current season window).
	//
	// Rank is the row's position in the server's order, +1 — the board's own
	// ordering, which settles a tied total on who reached it first. The same
	// rule /players applies, so a player's number is the same on both pages.
	import type { Snippet } from "svelte";
	import { resolve } from "$app/paths";
	import type { PlayedGamesRow } from "$lib/api-cloud";
	import { HOME_RANK_ROW } from "$lib/home/row-classes";
	import ProfileLink from "$lib/ProfileLink.svelte";
	import PlayerAvatar from "$lib/tournament/PlayerAvatar.svelte";
	import { COARSE_TAP_TARGET } from "$lib/ui/classes";
	import Panel from "$lib/ui/Panel.svelte";

	let {
		players,
		seasonLabel,
		viewerId,
		yourSeason,
	}: {
		players: PlayedGamesRow[];
		seasonLabel: string;
		// The signed-in viewer, whose own row is marked. Null when signed out.
		viewerId: string | null;
		// The viewer's own season. Omitted when signed out, and the rows take the
		// full width.
		yourSeason?: Snippet;
	} = $props();
</script>

<Panel
	title="Season standings · {seasonLabel}"
	link={{ label: "All players", href: resolve("/players") }}
>
	<div class="grid grid-cols-1 gap-4 {yourSeason ? 'sm:grid-cols-2' : ''}">
		{#if players.length === 0}
			<p class="text-sm text-tan opacity-70">
				No games played this season yet. Upload one and take the top spot.
			</p>
		{:else}
			<ol class="flex flex-col gap-1.5">
				{#each players as player, i (player.user_id)}
					{@const you = player.user_id === viewerId}
					<li
						class="{HOME_RANK_ROW} {you
							? 'border-orange'
							: 'border-transparent'}"
					>
						<span class="w-4 shrink-0 text-right font-bold text-gray-400"
							>{i + 1}</span
						>
						<PlayerAvatar avatarUrl={player.avatar_url} size={20} />
						<ProfileLink
							userId={player.user_id}
							slug={player.slug}
							class="min-w-0 flex-1 font-semibold transition-colors hover:text-orange {you
								? 'text-orange'
								: 'text-gray-200'} {COARSE_TAP_TARGET}"
						>
							<!-- Truncated on a span: a touch pointer makes the link a flex box,
						     which draws no ellipsis for its own text. -->
							<span class="block truncate">{player.display_name}</span>
						</ProfileLink>
						<span class="shrink-0 text-bright">{player.total}</span>
					</li>
				{/each}
			</ol>
		{/if}
		{@render yourSeason?.()}
	</div>
</Panel>
