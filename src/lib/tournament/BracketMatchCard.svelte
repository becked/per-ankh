<script lang="ts">
	// One match card, shared by SwissFlowBracket and ChampionshipBracketTree so
	// the two brackets draw the same card. The card links to the match popover;
	// the caller places it (a Swiss record bucket, a championship frame).
	import { resolve } from "$app/paths";
	import type { MapPoolEntry } from "$lib/api-cloud";
	import { SPRITE_MANIFEST } from "$lib/generated/sprite-manifest";
	import SpriteIcon from "$lib/game-detail/SpriteIcon.svelte";
	import PlayerAvatar from "$lib/tournament/PlayerAvatar.svelte";
	import {
		matchSlotArchetype,
		matchSlotAvatarUrl,
		matchSlotDisplayName,
		matchSlotNation,
		matchSlotOutcome,
	} from "$lib/tournament/match-occupant";
	import {
		archetypeSpriteKey,
		formatArchetype,
		nationName,
	} from "$lib/utils/formatting";
	import {
		type MatchDisplayStatus,
		MATCH_STATUS_LABEL,
	} from "$lib/tournament/parts";
	import { mapScriptLabel } from "$lib/tournament/map-scripts";
	import { padMatchNumber } from "$lib/tournament/match-numbers";
	import {
		mapPoolLabel,
		poolEntryById,
	} from "$lib/tournament/map-script-options";

	const MAP_ICON = SPRITE_MANIFEST["icons/MAP_OVERVIEW"];

	type CardMatch = {
		match_id: string;
		status: "pending" | "complete" | "forfeit" | "bye";
		slot_a_id: string | null;
		slot_b_id: string | null;
		winner_slot_id: string | null;
		map_pool_id: string | null;
		map_script: string | null;
		// Server-assigned "Match N"; null on byes and championship placeholders.
		match_number: number | null;
		slot_a_display_name: string | null;
		slot_b_display_name: string | null;
		slot_a_avatar_url: string | null;
		slot_b_avatar_url: string | null;
		slot_a_nation: string | null;
		slot_b_nation: string | null;
		slot_a_archetype: string | null;
		slot_b_archetype: string | null;
	};

	let {
		match,
		displayStatus,
		liveLabels,
		liveAvatars,
		mapPool,
		distinguishing,
		tournamentSlug,
		onMatchClick,
		placeholder = false,
		filled = true,
		round,
		highlightedSlot = null,
		onSlotHover,
	}: {
		match: CardMatch;
		// Parts-refined status for the chip. Unscheduled and null render none.
		displayStatus: MatchDisplayStatus | null;
		// Current-occupant name and avatar by slot_id, the fallback for a
		// pending match (see matchSlotDisplayName).
		liveLabels: Record<string, string>;
		liveAvatars: Record<string, string | null>;
		// The tournament's map_pool, to resolve the match's assigned instance
		// (by map_pool_id) for the compact label and its full-name tooltip.
		mapPool: MapPoolEntry[];
		// distinguishingOptions(mapPool), computed once per bracket.
		distinguishing: ReadonlySet<string>;
		tournamentSlug: string;
		// eslint-disable-next-line no-unused-vars -- param name is documentary
		onMatchClick: (matchId: string) => void;
		// A championship match synthesized for a round the backend hasn't
		// generated yet. Its empty sides wait on a feeder match, so they read
		// "TBD" rather than "BYE".
		placeholder?: boolean;
		// False when the card is the only thing in its frame
		// (ChampionshipBracketTree): the frame is then the one visible box,
		// and the card draws no fill of its own over it.
		filled?: boolean;
		// The Swiss hover-trace. SwissFlowBracket finds a player's rows by
		// data-slot-id and orders them by data-round, and owns the highlighted
		// slot; the card only reports hovers and lights or dims itself.
		round?: number;
		highlightedSlot?: string | null;
		// eslint-disable-next-line no-unused-vars -- param name is documentary
		onSlotHover?: (slotId: string | null) => void;
	} = $props();

	const onPath = $derived(
		highlightedSlot !== null &&
			(match.slot_a_id === highlightedSlot ||
				match.slot_b_id === highlightedSlot),
	);

	function handleClick(e: MouseEvent) {
		if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
		e.preventDefault();
		onMatchClick(match.match_id);
	}

	// Prefers the report-time snapshot for a decided match, so a later
	// substitution doesn't rewrite who played.
	function slotLabel(side: "a" | "b"): string {
		const slotId = side === "a" ? match.slot_a_id : match.slot_b_id;
		if (!slotId) return placeholder ? "TBD" : "BYE";
		return matchSlotDisplayName(match, side, liveLabels) ?? "—";
	}
</script>

<a
	class="match"
	class:placeholder
	class:unfilled={!filled}
	class:dimmed={highlightedSlot !== null && !onPath}
	class:on-path={onPath}
	data-match-id={match.match_id}
	href="{resolve('/tournaments/[slug]', {
		slug: tournamentSlug,
	})}?match={match.match_id}"
	onclick={handleClick}
>
	{#if match.match_number != null}
		<span class="match-num">{padMatchNumber(match.match_number)}</span>
	{/if}
	{@render sideRow("a")}
	{@render sideRow("b")}
	{#if match.map_script}
		{@const entry = poolEntryById(mapPool, match.map_pool_id)}
		{@const fullName = entry
			? mapPoolLabel(entry, distinguishing, false)
			: mapScriptLabel(match.map_script)}
		{@const shortName = entry
			? mapPoolLabel(entry, distinguishing, true)
			: mapScriptLabel(match.map_script)}
		<div class="map-row" title={fullName}>
			<img class="map-icon" src={MAP_ICON} alt="" />
			<span class="map-name">{shortName}</span>
		</div>
	{/if}
	{#if displayStatus && displayStatus !== "unscheduled"}
		<span class="status-chip status-{displayStatus}"
			>{MATCH_STATUS_LABEL[displayStatus]}</span
		>
	{/if}
</a>

{#snippet sideRow(side: "a" | "b")}
	{@const slotId = side === "a" ? match.slot_a_id : match.slot_b_id}
	{@const nation = matchSlotNation(match, side)}
	{@const archetype = matchSlotArchetype(match, side)}
	<div
		class="match-row"
		class:row-active={highlightedSlot !== null && slotId === highlightedSlot}
		class:beside-num={side === "a" && match.match_number != null}
		data-slot-id={slotId}
		data-round={round}
	>
		<span
			class="slot-hit"
			role="presentation"
			onmouseenter={onSlotHover ? () => onSlotHover(slotId) : undefined}
			onmouseleave={onSlotHover ? () => onSlotHover(null) : undefined}
		>
			{#if slotId}
				{#if nation}
					<SpriteIcon
						category="crests"
						value={nation}
						size={14}
						alt={nationName(nation)}
					/>
				{/if}
				{#if archetype}
					<SpriteIcon
						category="traits-trimmed"
						value={archetypeSpriteKey(archetype)}
						size={14}
						alt={formatArchetype(archetype)}
					/>
				{/if}
				<PlayerAvatar
					avatarUrl={matchSlotAvatarUrl(match, side, liveAvatars)}
					size={14}
				/>
			{/if}
			<span
				class="slot"
				class:winner={matchSlotOutcome(match, side) === "won"}
				class:tbd={placeholder && !slotId}
			>
				{slotLabel(side)}
			</span>
		</span>
	</div>
{/snippet}

<style>
	.match {
		position: relative;
		display: flex;
		flex-direction: column;
		gap: 0.15rem;
		padding: 0.3rem 0.4rem;
		border-radius: 0.25rem;
		background-color: rgb(var(--color-surface));
		color: rgb(var(--color-tan));
		font-size: 0.875rem;
		text-decoration: none;
		transition: background-color 0.1s;
		min-width: 0;
	}

	.match-num {
		position: absolute;
		top: 0.2rem;
		right: 0.35rem;
		font-variant-numeric: tabular-nums;
		font-size: 0.6875rem;
		line-height: 1;
		color: rgb(var(--color-tan));
		opacity: 0.45;
		pointer-events: none;
	}

	.match:hover {
		background-color: rgb(var(--color-surface-sunken));
	}

	/* A championship placeholder stands in for a round the backend hasn't
	   generated yet. Its flatter background marks it as not yet live without
	   dimming it, so an already-known advancer stays legible. */
	.match.placeholder {
		background-color: rgb(var(--color-surface-sunken));
	}
	.match.placeholder:hover {
		background-color: rgb(var(--color-surface-sunken-hover));
	}

	/* An unfilled card shows its frame's fill: surface-raised under a real
	   match, the panel's surface under a placeholder's unfilled frame. Its
	   hover takes the step above whichever it sits on. */
	.match.unfilled,
	.match.unfilled.placeholder {
		background-color: transparent;
	}
	.match.unfilled:hover {
		background-color: rgb(var(--color-surface-raised-hover));
	}
	.match.unfilled.placeholder:hover {
		background-color: rgb(var(--color-surface-hover));
	}

	/* Hover-trace: a player's card stays lit on its path while every other
	   card fades back, so the eye can follow one player across the rounds. */
	.match.dimmed {
		opacity: 0.2;
		transition: opacity 0.12s;
	}

	.match.on-path {
		background-color: rgb(var(--color-surface-raised));
		box-shadow: inset 0 0 0 1px rgb(var(--color-tan-light) / 0.25);
	}

	.match-row.row-active {
		margin: -0.1rem -0.2rem;
		padding: 0.1rem 0.2rem;
		border-radius: 0.2rem;
		background-color: rgb(var(--color-tan-light) / 0.1);
	}

	.match-row {
		display: flex;
		align-items: center;
		gap: 0.3rem;
		min-width: 0;
	}

	/* Hover hit-area: hugs the avatar + name so the trace triggers on the
	   player, not the empty space filling the rest of the card. Still shrinks
	   (flex-shrink) so long names ellipsize within the card. */
	.slot-hit {
		display: flex;
		align-items: center;
		gap: 0.3rem;
		min-width: 0;
		flex: 0 1 auto;
	}

	/* The match number sits over the first row's right end. That row stops
	   short of it by the number's width plus the row's gap, so a long name
	   ellipsizes before the number instead of running under it. */
	.match-row.beside-num .slot-hit {
		margin-right: 1.65rem;
	}

	.slot {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		flex: 1 1 auto;
		color: rgb(var(--color-tan-light));
	}

	.slot.winner {
		color: rgb(var(--color-orange));
		font-weight: 700;
	}

	/* An undetermined side of a placeholder match. */
	.slot.tbd {
		color: rgb(var(--color-tan-light) / 0.4);
		font-style: italic;
	}

	.map-row {
		display: flex;
		align-items: center;
		gap: 0.25rem;
		min-width: 0;
		margin-top: 0.15rem;
	}

	.map-icon {
		flex-shrink: 0;
		width: 0.8rem;
		height: 0.8rem;
		object-fit: contain;
		opacity: 0.7;
	}

	.map-name {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 0.6875rem;
		opacity: 0.75;
		color: rgb(var(--color-tan));
	}

	/* Per-match status chip: scheduled, in progress or completed. Sits at the
	   card's bottom edge; unscheduled matches render none. */
	.status-chip {
		align-self: flex-start;
		margin-top: 0.15rem;
		padding: 0.02rem 0.3rem;
		border-radius: 0.2rem;
		/* PILL_CLASS's size for the same kind of chip. */
		font-size: 10px;
		font-weight: 700;
		text-transform: uppercase;
		letter-spacing: 0.03em;
		line-height: 1.5;
	}
	.status-scheduled {
		background-color: rgb(var(--color-tan-light) / 0.14);
		color: rgb(var(--color-tan-light));
	}
	.status-in_progress {
		background-color: rgb(var(--color-orange) / 0.18);
		color: rgb(var(--color-orange));
	}
	.status-completed {
		background-color: rgb(var(--color-success) / 0.14);
		color: rgb(var(--color-success));
		opacity: 0.85;
	}
</style>
