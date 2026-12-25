<script lang="ts">
	// The signed-in viewer's next match in the featured tournament, as one slim
	// row under home's pitch. The page picks the match (pickNextMatch), as the
	// tournament page's own Your Next Match panel does.
	import { resolve } from "$app/paths";
	import type {
		BracketResponse,
		TournamentDetail,
		TournamentMatch,
		UserMe,
	} from "$lib/api-cloud";
	import { clockFaceIs12Hour } from "$lib/stores/clock-face.svelte";
	import { clockZone } from "$lib/stores/zone-preference.svelte";
	import { matchRoundLabel } from "$lib/tournament/championship-rounds";
	import {
		distinguishingOptions,
		mapPoolLabel,
		poolEntryById,
	} from "$lib/tournament/map-script-options";
	import {
		matchSlotDisplayName,
		matchSlotUserId,
	} from "$lib/tournament/match-occupant";
	import {
		matchSortInstant,
		rowCanSchedule,
		toMatchRows,
	} from "$lib/tournament/matches-table";
	import SchedulePopover from "$lib/tournament/SchedulePopover.svelte";
	import type { SlotMaps } from "$lib/tournament/slot-identity";
	import { SECONDARY_BTN } from "$lib/ui/classes";
	import { phoneLayout } from "$lib/ui/phone-layout.svelte";
	import { formatScheduledInZone } from "$lib/utils/formatting";

	let {
		tournament,
		match,
		bracket,
		slots,
		user,
	}: {
		tournament: TournamentDetail;
		match: TournamentMatch;
		bracket: BracketResponse;
		slots: SlotMaps;
		user: UserMe;
	} = $props();

	const opponentSide = $derived(
		matchSlotUserId(match, "a", slots.userIds) === user.user_id ? "b" : "a",
	);
	const opponent = $derived(
		matchSlotDisplayName(match, opponentSide, slots.labels) ?? "TBD",
	);

	const mapLabel = $derived.by(() => {
		const entry = poolEntryById(tournament.map_pool, match.map_pool_id);
		return entry
			? mapPoolLabel(entry, distinguishingOptions(tournament.map_pool), true)
			: null;
	});
	const time = $derived(
		formatScheduledInZone(
			matchSortInstant(match),
			clockZone(),
			clockFaceIs12Hour(),
		) ||
			// The match list's wording (MatchTable), which has the reason.
			(match.is_placeholder ? "Awaiting prior round" : "Not scheduled"),
	);
	const details = $derived(
		[tournament.name, matchRoundLabel(match, bracket), mapLabel, time].filter(
			Boolean,
		),
	);

	const canSchedule = $derived(
		toMatchRows([match]).some((row) =>
			rowCanSchedule(row, slots.userIds, user, tournament.is_viewer_admin),
		),
	);
</script>

<section
	class="flex flex-col gap-3 rounded-lg bg-surface px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
>
	<a
		href="{resolve('/tournaments/[slug]', {
			slug: tournament.slug,
		})}?match={encodeURIComponent(match.match_id)}"
		class="group min-w-0"
	>
		<h2 class="text-base font-bold text-gray-200 group-hover:text-orange">
			Your next match: {opponent}
		</h2>
		<p class="mt-0.5 text-sm text-tan">{details.join(" · ")}</p>
	</a>
	{#if canSchedule || !phoneLayout.current}
		<div class="flex shrink-0 items-center gap-2">
			{#if canSchedule}
				<SchedulePopover {match} {tournament} />
			{/if}
			<!-- Uploading isn't offered on a phone (#454). -->
			{#if !phoneLayout.current}
				<a href={resolve("/upload")} class={SECONDARY_BTN}>Upload save</a>
			{/if}
		</div>
	{/if}
</section>
