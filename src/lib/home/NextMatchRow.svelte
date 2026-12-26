<script lang="ts">
	// The signed-in viewer's next match in the featured tournament, as one slim
	// row in home's callout. The page picks the match (pickNextMatch), as the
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
		matchSlotAvatarUrl,
		matchSlotDisplayName,
		matchSlotUserId,
	} from "$lib/tournament/match-occupant";
	import {
		matchSortInstant,
		rowCanSchedule,
		toMatchRows,
	} from "$lib/tournament/matches-table";
	import PlayerAvatar from "$lib/tournament/PlayerAvatar.svelte";
	import SchedulePopover from "$lib/tournament/SchedulePopover.svelte";
	import type { SlotMaps } from "$lib/tournament/slot-identity";
	import { ICON_LABEL_BTN } from "$lib/ui/classes";
	import PanelInset from "$lib/ui/PanelInset.svelte";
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
		matchSlotDisplayName(match, opponentSide, slots.labels),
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
		[matchRoundLabel(match, bracket), mapLabel, time].filter(Boolean),
	);

	const canSchedule = $derived(
		toMatchRows([match]).some((row) =>
			rowCanSchedule(row, slots.userIds, user, tournament.is_viewer_admin),
		),
	);
</script>

<div class="min-w-0">
	<h3 class="text-base font-bold text-gray-200">Your next match</h3>
	<PanelInset
		overArt
		class="mt-2 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between"
	>
		<a
			href="{resolve('/tournaments/[slug]', {
				slug: tournament.slug,
			})}?match={encodeURIComponent(match.match_id)}"
			class="group min-w-0"
		>
			<p
				class="flex min-w-0 items-center gap-1 text-base font-bold text-gray-200 group-hover:text-orange"
			>
				{#if opponent}
					<PlayerAvatar
						avatarUrl={matchSlotAvatarUrl(match, opponentSide, slots.avatars)}
						size={16}
					/>
				{/if}
				<span class="truncate">{opponent ?? "TBD"}</span>
			</p>
			<p class="mt-0.5 text-sm text-tan">{details.join(" · ")}</p>
		</a>
		{#if canSchedule || !phoneLayout.current}
			<div class="flex shrink-0 items-center gap-2">
				{#if canSchedule}
					<SchedulePopover {match} {tournament} />
				{/if}
				<!-- Uploading isn't offered on a phone (#454). -->
				{#if !phoneLayout.current}
					<a href={resolve("/upload")} class={ICON_LABEL_BTN}>
						<svg
							xmlns="http://www.w3.org/2000/svg"
							class="h-3.5 w-3.5"
							fill="none"
							viewBox="0 0 24 24"
							stroke="currentColor"
							stroke-width="2"
							aria-hidden="true"
						>
							<path
								stroke-linecap="round"
								stroke-linejoin="round"
								d="M4 16v2a2 2 0 002 2h12a2 2 0 002-2v-2M12 4v12m0-12l-4 4m4-4l4 4"
							/>
						</svg>
						Upload save
					</a>
				{/if}
			</div>
		{/if}
	</PanelInset>
</div>
