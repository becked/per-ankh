<script lang="ts">
	// A Swiss division's Rounds view on a phone (#454): one round per screen
	// (RoundPager), its matches framed by the record they were paired at, as
	// SwissFlowBracket's buckets frame them. The last screen lists the
	// players who have advanced and those eliminated. It opens on the latest
	// round. A card opens the match detail as SwissFlowBracket's do.
	import type {
		MapPoolEntry,
		SlotStanding,
		TournamentMatch,
	} from "$lib/api-cloud";
	import ProfileLink from "$lib/ProfileLink.svelte";
	import BracketMatchCard from "$lib/tournament/BracketMatchCard.svelte";
	import PlayerAvatar from "$lib/tournament/PlayerAvatar.svelte";
	import { distinguishingOptions } from "$lib/tournament/map-script-options";
	import { matchDisplayStatus } from "$lib/tournament/parts";
	import RoundPager from "$lib/tournament/RoundPager.svelte";
	import {
		swissFlowLayout,
		swissSlotLookups,
		type StatusChip,
	} from "$lib/tournament/swiss-flow";
	import { BRACKET_FRAME_CLASS, COARSE_TAP_TARGET } from "$lib/ui/classes";
	import { formatRecord } from "$lib/utils/formatting";

	let {
		winsToAdvance,
		lossesToEliminate,
		standings,
		matches,
		tournamentSlug,
		mapPool,
		onMatchClick,
	}: {
		winsToAdvance: number;
		lossesToEliminate: number;
		standings: SlotStanding[];
		// Swiss matches for THIS division only.
		matches: TournamentMatch[];
		tournamentSlug: string;
		mapPool: MapPoolEntry[];
		// eslint-disable-next-line no-unused-vars -- param name is documentary
		onMatchClick: (matchId: string) => void;
	} = $props();

	const STATUS_KEY = "status";

	const distinguishing = $derived(distinguishingOptions(mapPool));
	const slots = $derived(swissSlotLookups(standings));
	const layout = $derived(
		swissFlowLayout(matches, standings, winsToAdvance, lossesToEliminate),
	);

	const pages = $derived([
		...Array.from({ length: layout.maxRoundSeen }, (_, i) => ({
			key: String(i + 1),
			label: `Round ${i + 1}`,
		})),
		{ key: STATUS_KEY, label: "Status" },
	]);

	// A round's records top to bottom as the pairing ranks them (and the grid
	// stacks them): more wins first, then fewer losses.
	function bucketsIn(round: number) {
		return layout.buckets
			.filter((b) => b.round === round)
			.sort((a, b) => b.wins - a.wins || a.losses - b.losses);
	}
</script>

{#snippet statusList(
	label: string,
	chips: StatusChip[],
	labelClass: string,
	rowClass: string,
)}
	<section>
		<h3
			class="mb-1 text-[0.65rem] font-bold uppercase tracking-wide {labelClass}"
		>
			{label}
		</h3>
		{#if chips.length === 0}
			<p class="text-xs text-tan opacity-40">—</p>
		{:else}
			<ul class="flex flex-col gap-1">
				{#each chips as c (c.slot_id)}
					<li
						class="flex items-center justify-between gap-2 rounded px-2 py-1 text-xs {rowClass}"
					>
						<ProfileLink
							userId={slots.userIds[c.slot_id] ?? null}
							slug={slots.slugs[c.slot_id] ?? null}
							class="flex min-w-0 flex-1 items-center gap-2 hover:underline {COARSE_TAP_TARGET}"
						>
							<PlayerAvatar avatarUrl={slots.avatars[c.slot_id]} size={16} />
							<span class="truncate">{slots.labels[c.slot_id] ?? "—"}</span>
						</ProfileLink>
						<span class="shrink-0 font-mono opacity-70">
							{formatRecord(c.finalWins, c.finalLosses)}
						</span>
					</li>
				{/each}
			</ul>
		{/if}
	</section>
{/snippet}

<RoundPager
	{pages}
	initial={layout.maxRoundSeen > 0 ? String(layout.maxRoundSeen) : STATUS_KEY}
	ariaLabel="Rounds"
>
	{#snippet page(key)}
		{#if key === STATUS_KEY}
			<div class="flex flex-col gap-4">
				{@render statusList(
					"Advancing",
					layout.advanced,
					"text-success",
					"bg-success/15 text-success",
				)}
				{@render statusList(
					"Eliminated",
					layout.eliminated,
					"text-danger",
					"bg-danger/10 text-danger",
				)}
			</div>
		{:else}
			{@const round = Number(key)}
			<div class="flex flex-col gap-4">
				{#each bucketsIn(round) as b (`${b.wins}-${b.losses}`)}
					<section class={BRACKET_FRAME_CLASS}>
						<h3 class="mb-1 font-mono text-xs font-bold text-tan opacity-60">
							{formatRecord(b.wins, b.losses)}
						</h3>
						<div class="flex flex-col gap-2">
							{#each b.matches as m (m.match_id)}
								<BracketMatchCard
									match={m}
									displayStatus={matchDisplayStatus(m)}
									liveLabels={slots.labels}
									liveAvatars={slots.avatars}
									{mapPool}
									{distinguishing}
									{tournamentSlug}
									{onMatchClick}
									{round}
								/>
							{/each}
						</div>
					</section>
				{/each}
			</div>
		{/if}
	{/snippet}
</RoundPager>
