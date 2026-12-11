<script lang="ts">
	// The championship bracket on a phone (#454): one round per screen
	// (RoundPager), its matches as full-width cards in feeder order, so the
	// first two cards of a round feed the first card of the next. Each pair
	// that feeds one match sits in its own frame. It opens on the
	// round being played. A card opens the match detail as
	// ChampionshipBracketTree's do.
	import type { BracketResponse, MapPoolEntry } from "$lib/api-cloud";
	import BracketMatchCard from "$lib/tournament/BracketMatchCard.svelte";
	import {
		championshipLiveSlots,
		championshipRounds,
		roundTitle,
	} from "$lib/tournament/championship-rounds";
	import { distinguishingOptions } from "$lib/tournament/map-script-options";
	import RoundPager from "$lib/tournament/RoundPager.svelte";
	import {
		BRACKET_FRAME_CLASS,
		BRACKET_PLACEHOLDER_FRAME_CLASS,
	} from "$lib/ui/classes";

	let {
		bracket,
		tournamentSlug,
		mapPool,
		onMatchClick,
	}: {
		bracket: BracketResponse;
		tournamentSlug: string;
		mapPool: MapPoolEntry[];
		// eslint-disable-next-line no-unused-vars -- param name is documentary
		onMatchClick: (matchId: string) => void;
	} = $props();

	const distinguishing = $derived(distinguishingOptions(mapPool));
	const live = $derived(championshipLiveSlots(bracket));
	const rounds = $derived(championshipRounds(bracket));

	const pages = $derived(
		rounds.map((r) => ({
			key: String(r.round_number),
			label: roundTitle(r.round_number, rounds.length),
		})),
	);

	// The first round still being played; once every match is decided, the
	// last round the server has created.
	const current = $derived.by(() => {
		const real = rounds.filter((r) => r.matches.some((m) => !m.is_placeholder));
		const playing = real.find((r) =>
			r.matches.some((m) => !m.is_placeholder && m.status === "pending"),
		);
		return String((playing ?? real.at(-1))?.round_number ?? 1);
	});

	function pairsOf<T>(matches: T[]): T[][] {
		const out: T[][] = [];
		for (let i = 0; i < matches.length; i += 2) {
			out.push(matches.slice(i, i + 2));
		}
		return out;
	}
</script>

<RoundPager {pages} initial={current} ariaLabel="Championship rounds">
	{#snippet page(key)}
		{@const round = rounds.find((r) => String(r.round_number) === key)}
		{#if round}
			<div class="flex flex-col gap-4">
				{#each pairsOf(round.matches) as pair, i (i)}
					<div
						class="flex flex-col gap-2 {pair.every((m) => m.is_placeholder)
							? BRACKET_PLACEHOLDER_FRAME_CLASS
							: BRACKET_FRAME_CLASS}"
					>
						{#each pair as m (m.match_id)}
							<BracketMatchCard
								match={m}
								displayStatus={m.display_status}
								liveLabels={live.labels}
								liveAvatars={live.avatars}
								{mapPool}
								{distinguishing}
								{tournamentSlug}
								{onMatchClick}
								placeholder={m.is_placeholder}
							/>
						{/each}
					</div>
				{/each}
			</div>
		{/if}
	{/snippet}
</RoundPager>
