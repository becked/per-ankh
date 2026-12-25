<script lang="ts">
	// The featured tournament on home: its live and upcoming matches, over the
	// tournament picture.
	import { resolve } from "$app/paths";
	import type {
		BracketResponse,
		StandingsResponse,
		TournamentDetail,
		TournamentMatch,
	} from "$lib/api-cloud";
	import { buildSlotMaps } from "$lib/tournament/slot-identity";
	import PanelInset from "$lib/ui/PanelInset.svelte";
	import TournamentUpcomingInset from "./TournamentUpcomingInset.svelte";

	let {
		tournament,
		standings,
		bracket,
		matches,
	}: {
		tournament: TournamentDetail;
		standings: StandingsResponse;
		bracket: BracketResponse;
		matches: TournamentMatch[];
	} = $props();

	// The standings list the Swiss slots only. A pending championship match's
	// sides are championship slots, which only the bracket names.
	const slots = $derived(buildSlotMaps(standings, bracket));
</script>

<!-- The picture fills the band, as the map does in the latest save's band beside
     it (FeaturedGameBand), and the whole band opens the tournament. The picture
     is cropped from the bottom, because its peaks are at the top.

     The inner box sets the height: in proportion to the width up to 24rem, and
     more when the matches need it, such as on a phone. The section can stretch
     past it to match its neighbour. -->
<section
	class="relative flex flex-col justify-center overflow-hidden rounded-lg bg-surface transition duration-150 hover:shadow-lg"
>
	<img
		src="/tournament-clouds.webp"
		alt=""
		width="1684"
		height="1014"
		class="absolute inset-0 h-full w-full object-cover object-top"
	/>
	<a
		href={resolve("/tournaments/[slug]", { slug: tournament.slug })}
		class="absolute inset-0 z-10 rounded-lg"
		aria-label={tournament.name}
	></a>
	<!-- Equal rows above and below the matches put them in the middle of the
	     picture, with the name in the top one. -->
	<div
		class="relative grid aspect-[1280/485] max-h-96 w-full grow grid-cols-1 grid-rows-[1fr_auto_1fr] gap-y-3 px-5 py-4"
	>
		<PanelInset overArt class="w-fit self-start">
			<h2 class="text-[11px] font-bold uppercase tracking-wide text-tan">
				{tournament.name}
			</h2>
		</PanelInset>
		<div class="mx-auto w-full max-w-md">
			<TournamentUpcomingInset {matches} {bracket} {slots} />
		</div>
	</div>
</section>
