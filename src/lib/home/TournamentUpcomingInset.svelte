<script lang="ts">
	// The featured tournament's sittings, live ones first, then soonest, in
	// its home panel. A match split across days contributes one row per
	// sitting. With no sitting to show, the standings take their place.
	//
	// The times are in the viewer's own clock (pa_zone and pa_clock), which the
	// tournament pages' toggles write. Home only reads it.
	import type {
		BracketResponse,
		StandingsResponse,
		TournamentMatch,
	} from "$lib/api-cloud";
	import { clockFaceIs12Hour } from "$lib/stores/clock-face.svelte";
	import { nowMs } from "$lib/stores/now.svelte";
	import { clockZone } from "$lib/stores/zone-preference.svelte";
	import { matchRoundLabel } from "$lib/tournament/championship-rounds";
	import type { NumberedPart } from "$lib/tournament/parts";
	import { liveAndUpcoming } from "$lib/tournament/schedule";
	import type { SlotMaps } from "$lib/tournament/slot-identity";
	import { PILL_CLASS } from "$lib/ui/classes";
	import PanelInset from "$lib/ui/PanelInset.svelte";
	import { formatScheduledInZone } from "$lib/utils/formatting";
	import MatchupNames from "./MatchupNames.svelte";
	import TournamentStandingsInset from "./TournamentStandingsInset.svelte";

	let {
		matches,
		bracket,
		standings,
		isComplete,
		slots,
	}: {
		matches: TournamentMatch[];
		bracket: BracketResponse;
		standings: StandingsResponse;
		// Whether the tournament is over, which is when it has a champion.
		isComplete: boolean;
		slots: SlotMaps;
	} = $props();

	const MAX_ROWS = 3;

	// Reactive via nowMs(): a sitting crosses upcoming → live → gone as the
	// clock advances, without a refetch.
	const split = $derived(liveAndUpcoming(matches, nowMs()));
	const rows = $derived(
		[
			...split.live.map((sitting) => ({ sitting, live: true })),
			...split.upcoming.map((sitting) => ({ sitting, live: false })),
		].slice(0, MAX_ROWS),
	);

	function details({ match, part, partNumber, split }: NumberedPart): string {
		const casters = part.casters
			.map((c) => c.display_name ?? c.name)
			.filter(Boolean);
		return [
			matchRoundLabel(match, bracket),
			split ? `Part ${partNumber}` : null,
			casters.length > 0 ? `cast by ${casters.join(", ")}` : "needs a caster",
		]
			.filter(Boolean)
			.join(" · ");
	}
</script>

<!-- As tall as MAX_ROWS rows, however many there are, so the panel keeps its
     height when a sitting starts or ends. -->
<div class="flex min-h-[9.75rem] flex-col justify-center">
	{#if rows.length > 0}
		<ul
			class="mx-auto flex w-full max-w-md flex-col gap-3"
			aria-label="Live and upcoming matches"
		>
			{#each rows as { sitting, live } (sitting.match.match_id + ":" + sitting.partNumber)}
				<li>
					<!-- The box of the latest game's band beside it (FeaturedGameBand),
					     with smaller text. -->
					<PanelInset
						overArt
						class="flex items-center justify-between gap-3 py-1"
					>
						<div class="min-w-0">
							<p
								class="flex items-center gap-x-2 text-sm font-bold text-gray-200"
							>
								<MatchupNames match={sitting.match} {slots} />
							</p>
							<p class="text-xs text-tan">{details(sitting)}</p>
						</div>
						{#if live}
							<span class="shrink-0 {PILL_CLASS} bg-orange/15 text-orange"
								>Live</span
							>
						{:else}
							<span class="shrink-0 text-right text-xs text-tan">
								{formatScheduledInZone(
									sitting.part.scheduled_at,
									clockZone(),
									clockFaceIs12Hour(),
								)}
							</span>
						{/if}
					</PanelInset>
				</li>
			{/each}
		</ul>
	{:else}
		<TournamentStandingsInset {standings} {bracket} {isComplete} />
	{/if}
</div>
