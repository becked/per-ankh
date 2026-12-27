<script lang="ts">
	// The featured tournament's live and upcoming sittings, in home's
	// tournament panel under the viewer's next match. Each one opens its match.
	import { resolve } from "$app/paths";
	import type { BracketResponse, TournamentDetail } from "$lib/api-cloud";
	import { HOME_ROW_SUB, HOME_ROW_TITLE } from "$lib/home/row-classes";
	import { clockFaceIs12Hour } from "$lib/stores/clock-face.svelte";
	import { clockZone } from "$lib/stores/zone-preference.svelte";
	import { matchRoundLabel } from "$lib/tournament/championship-rounds";
	import type { NumberedPart } from "$lib/tournament/parts";
	import PlayerAvatar from "$lib/tournament/PlayerAvatar.svelte";
	import type { SlotMaps } from "$lib/tournament/slot-identity";
	import { COARSE_TAP_TARGET, PILL_CLASS } from "$lib/ui/classes";
	import PanelInset from "$lib/ui/PanelInset.svelte";
	import { formatScheduledInZone } from "$lib/utils/formatting";
	import MatchupNames from "./MatchupNames.svelte";

	let {
		tournament,
		bracket,
		sittings,
		slots,
		sideBySide,
	}: {
		tournament: TournamentDetail;
		bracket: BracketResponse;
		// Live ones first, then soonest. Never empty.
		sittings: { sitting: NumberedPart; live: boolean }[];
		slots: SlotMaps;
		// One row of equal boxes on a wide window, for a panel as wide as the
		// page. Stacked otherwise.
		sideBySide: boolean;
	} = $props();

	const tournamentHref = $derived(
		resolve("/tournaments/[slug]", { slug: tournament.slug }),
	);

	// The round, and which part when the match is split.
	function roundAndPart(np: NumberedPart): string {
		return [
			matchRoundLabel(np.match, bracket),
			np.split ? `Part ${np.partNumber}` : null,
		]
			.filter(Boolean)
			.join(" · ");
	}
</script>

<div class="min-w-0">
	<!-- eslint-disable svelte/no-navigation-without-resolve -- tournamentHref is resolved above -->
	<h3 class="text-sm font-semibold text-gray-200">
		<a href={tournamentHref} class="hover:text-orange {COARSE_TAP_TARGET}"
			>Live & Upcoming</a
		>
	</h3>
	<!-- Stacked, as tall as the page's MAX_SITTINGS rows however many there are,
	     so the page below doesn't move when a sitting starts or ends. -->
	<ul
		class="mt-2 grid min-h-[11.125rem] content-start gap-2 {sideBySide
			? 'lg:min-h-0 lg:auto-cols-fr lg:grid-flow-col'
			: ''}"
	>
		{#each sittings as { sitting, live } (sitting.match.match_id + ":" + sitting.partNumber)}
			{@const where = roundAndPart(sitting)}
			{@const casters = sitting.part.casters.filter(
				(c) => c.display_name ?? c.name,
			)}
			<li class="min-w-0">
				<a
					href="{tournamentHref}?match={encodeURIComponent(
						sitting.match.match_id,
					)}"
					class="block rounded-lg transition duration-150 hover:shadow-lg"
				>
					<PanelInset overArt class="flex items-center justify-between gap-3">
						<div class="min-w-0">
							<p class="flex items-center gap-x-1.5 {HOME_ROW_TITLE}">
								<MatchupNames match={sitting.match} {slots} />
							</p>
							<p class="flex flex-wrap items-center gap-x-1 {HOME_ROW_SUB}">
								{#if where}
									<span>{where} ·</span>
								{/if}
								{#if casters.length > 0}
									<span>cast by</span>
									{#each casters as caster, i (i)}
										<span class="flex min-w-0 items-center gap-1">
											<PlayerAvatar avatarUrl={caster.avatar_url} size={12} />
											<span class="truncate"
												>{caster.display_name ?? caster.name}{i <
												casters.length - 1
													? ","
													: ""}</span
											>
										</span>
									{/each}
								{:else}
									<span>needs a caster</span>
								{/if}
							</p>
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
				</a>
			</li>
		{/each}
	</ul>
	<!-- eslint-enable svelte/no-navigation-without-resolve -->
</div>
