<script lang="ts">
	import type { BracketResponse, MapPoolEntry } from "$lib/api-cloud";
	import BracketMatchCard from "$lib/tournament/BracketMatchCard.svelte";
	import {
		matchDisplayStatus,
		type MatchDisplayStatus,
	} from "$lib/tournament/parts";
	import { distinguishingOptions } from "$lib/tournament/map-script-options";

	let {
		bracket,
		tournamentSlug,
		mapPool,
		onMatchClick,
	}: {
		bracket: BracketResponse;
		tournamentSlug: string;
		// The tournament's map_pool — used to resolve each match's assigned
		// instance (by map_pool_id) for its full map name.
		mapPool: MapPoolEntry[];
		// eslint-disable-next-line no-unused-vars -- param name is documentary
		onMatchClick: (matchId: string) => void;
	} = $props();

	// Options that vary across the pool — drives which variant the compact
	// map label on each match card surfaces.
	const distinguishing = $derived(distinguishingOptions(mapPool));

	// Box / spacing geometry. Each match sits in a fixed-size frame so the
	// bracket math stays exact regardless of slot name length (long names
	// ellipsize). MATCH_W is SwissFlowBracket's round-column width; MATCH_H fits
	// the round label plus a card with both player rows, the map row and the
	// status chip.
	const MATCH_W = 192;
	const MATCH_H = 122;
	const COL_GAP = 64;
	const R1_GAP = 16; // extra vertical gap between adjacent R1 matches

	// Live (current-occupant) lookup maps used as fall-through for pending
	// matches and for synthesized placeholder cells in unreported rounds.
	const liveLabelBySlot = $derived.by(() => {
		const out: Record<string, string> = {};
		for (const s of bracket.slots) {
			out[s.slot_id] = s.display_name ?? `seed ${s.championship_seed ?? "?"}`;
		}
		return out;
	});

	const liveAvatarBySlot = $derived.by(() => {
		const out: Record<string, string | null> = {};
		for (const s of bracket.slots) {
			out[s.slot_id] = s.avatar_url;
		}
		return out;
	});

	function roundTitle(roundNumber: number, totalRounds: number): string {
		if (roundNumber === totalRounds) return "Final";
		if (roundNumber === totalRounds - 1) return "Semifinal";
		if (roundNumber === totalRounds - 2) return "Quarterfinal";
		return `Round ${roundNumber}`;
	}

	// Build positioned match list + connector path list.
	type PositionedMatch = {
		match_id: string;
		round_index: number; // 0-based
		match_index: number; // 0-based within the round
		slot_a_id: string | null;
		slot_b_id: string | null;
		winner_slot_id: string | null;
		map_pool_id: string | null;
		map_script: string | null;
		left: number;
		top: number;
		centerY: number;
		status: "pending" | "complete" | "forfeit" | "bye";
		// Parts-refined status for the card chip (null on placeholders/byes).
		display_status: MatchDisplayStatus | null;
		is_placeholder: boolean;
		// Server-assigned "Match N" (null on byes and synthesized placeholders).
		match_number: number | null;
		// Snapshot-derived fields propagated from the underlying real match
		// (migration 0024). NULL on synthesized placeholders and on
		// still-pending matches.
		slot_a_display_name: string | null;
		slot_a_user_id: string | null;
		slot_a_avatar_url: string | null;
		slot_a_nation: string | null;
		slot_a_archetype: string | null;
		slot_b_display_name: string | null;
		slot_b_user_id: string | null;
		slot_b_avatar_url: string | null;
		slot_b_nation: string | null;
		slot_b_archetype: string | null;
	};

	// A match in the bracket model: either a real DB match or a synthesized
	// placeholder standing in for a future round.
	type BracketMatch = {
		match_id: string; // real match_id, or a synthetic key for placeholders
		slot_a_id: string | null;
		slot_b_id: string | null;
		winner_slot_id: string | null;
		map_pool_id: string | null;
		map_script: string | null;
		status: "pending" | "complete" | "forfeit" | "bye";
		display_status: MatchDisplayStatus | null;
		is_placeholder: boolean;
		// Server-assigned "Match N" (null on byes and synthesized placeholders).
		match_number: number | null;
		slot_a_display_name: string | null;
		slot_a_user_id: string | null;
		slot_a_avatar_url: string | null;
		slot_a_nation: string | null;
		slot_a_archetype: string | null;
		slot_b_display_name: string | null;
		slot_b_user_id: string | null;
		slot_b_avatar_url: string | null;
		slot_b_nation: string | null;
		slot_b_archetype: string | null;
	};

	type BracketRoundModel = {
		round_id: string;
		round_number: number;
		matches: BracketMatch[];
	};

	// The championship's full round structure, including rounds the backend
	// hasn't generated yet. Future rounds are materialized lazily server-side
	// (a round is only created once the prior round completes), so to render
	// the complete bracket we synthesize the missing rounds here.
	//
	// Bracket depth is fixed by round 1's match count: R1 holds bracket_size/2
	// matches and the field halves each round down to a single final, so
	// totalRounds = log2(r1Count) + 1. bracket_size is always a power of two,
	// so r1Count is too and the log is exact.
	//
	// A synthesized match pre-fills a slot only when its feeder match already
	// has a winner (a completed match or a bye); otherwise the slot stays null
	// and renders as "TBD". Synthesized matches never carry a winner of their
	// own, so prefill only ever propagates outward from real, decided matches.
	const fullRounds = $derived.by<BracketRoundModel[]>(() => {
		const real = [...bracket.rounds].sort(
			(a, b) => a.round_number - b.round_number,
		);
		if (real.length === 0) return [];

		const model: BracketRoundModel[] = real.map((r) => ({
			round_id: r.round_id,
			round_number: r.round_number,
			matches: r.matches.map((m) => ({
				match_id: m.match_id,
				slot_a_id: m.slot_a_id,
				slot_b_id: m.slot_b_id,
				winner_slot_id: m.winner_slot_id,
				map_pool_id: m.map_pool_id,
				map_script: m.map_script,
				status: m.status,
				display_status: matchDisplayStatus(m),
				is_placeholder: false,
				match_number: m.match_number,
				slot_a_display_name: m.slot_a_display_name,
				slot_a_user_id: m.slot_a_user_id,
				slot_a_avatar_url: m.slot_a_avatar_url,
				slot_a_nation: m.slot_a_nation,
				slot_a_archetype: m.slot_a_archetype,
				slot_b_display_name: m.slot_b_display_name,
				slot_b_user_id: m.slot_b_user_id,
				slot_b_avatar_url: m.slot_b_avatar_url,
				slot_b_nation: m.slot_b_nation,
				slot_b_archetype: m.slot_b_archetype,
			})),
		}));

		const r1Count = model[0].matches.length;
		const totalRounds = Math.round(Math.log2(r1Count)) + 1;

		// Append synthesized rounds until the bracket reaches full depth. Round
		// numbers are contiguous from 1, so the next round's number is always
		// the current model length + 1, and its feeder is the prior round.
		for (
			let roundNumber = model.length + 1;
			roundNumber <= totalRounds;
			roundNumber++
		) {
			const prior = model[roundNumber - 2];
			const matches: BracketMatch[] = [];
			for (let k = 0; k < prior.matches.length / 2; k++) {
				const feederA = prior.matches[2 * k];
				const feederB = prior.matches[2 * k + 1];
				matches.push({
					match_id: `placeholder-r${roundNumber}-m${k}`,
					slot_a_id: feederA?.winner_slot_id ?? null,
					slot_b_id: feederB?.winner_slot_id ?? null,
					winner_slot_id: null,
					map_pool_id: null,
					map_script: null,
					status: "pending",
					display_status: null,
					is_placeholder: true,
					match_number: null,
					slot_a_display_name: null,
					slot_a_user_id: null,
					slot_a_avatar_url: null,
					slot_a_nation: null,
					slot_a_archetype: null,
					slot_b_display_name: null,
					slot_b_user_id: null,
					slot_b_avatar_url: null,
					slot_b_nation: null,
					slot_b_archetype: null,
				});
			}
			model.push({
				round_id: `placeholder-round-${roundNumber}`,
				round_number: roundNumber,
				matches,
			});
		}

		return model;
	});

	const layout = $derived.by(() => {
		const rounds = fullRounds;
		if (rounds.length === 0) {
			return {
				matches: [] as PositionedMatch[],
				connectors: [] as string[],
				width: 0,
				height: 0,
			};
		}
		const r1Count = rounds[0].matches.length;
		// Unit cell = match height + r1 gap, so adjacent R1 matches sit
		// MATCH_H + R1_GAP apart center-to-center. Centers shift up by half
		// the gap so the first frame starts at 0 and the last ends at
		// `height`: an overhang would scroll .bracket-scroll vertically.
		const cell = MATCH_H + R1_GAP;

		const positions: PositionedMatch[] = [];
		// Index per round of match positions for connector wiring.
		const centersByRound: number[][] = rounds.map(() => []);

		rounds.forEach((round, rIdx) => {
			const span = Math.pow(2, rIdx); // R1 matches per match in this round
			round.matches.forEach((m, kIdx) => {
				const centerY = (kIdx + 0.5) * span * cell - R1_GAP / 2;
				const top = centerY - MATCH_H / 2;
				const left = rIdx * (MATCH_W + COL_GAP);
				positions.push({
					match_id: m.match_id,
					round_index: rIdx,
					match_index: kIdx,
					slot_a_id: m.slot_a_id,
					slot_b_id: m.slot_b_id,
					winner_slot_id: m.winner_slot_id,
					map_pool_id: m.map_pool_id,
					map_script: m.map_script,
					left,
					top,
					centerY,
					status: m.status,
					display_status: m.display_status,
					is_placeholder: m.is_placeholder,
					match_number: m.match_number,
					slot_a_display_name: m.slot_a_display_name,
					slot_a_user_id: m.slot_a_user_id,
					slot_a_avatar_url: m.slot_a_avatar_url,
					slot_a_nation: m.slot_a_nation,
					slot_a_archetype: m.slot_a_archetype,
					slot_b_display_name: m.slot_b_display_name,
					slot_b_user_id: m.slot_b_user_id,
					slot_b_avatar_url: m.slot_b_avatar_url,
					slot_b_nation: m.slot_b_nation,
					slot_b_archetype: m.slot_b_archetype,
				});
				centersByRound[rIdx][kIdx] = centerY;
			});
		});

		// Connectors: for each match in round R+1, draw two elbow paths from
		// the right edge of feeder matches 2k and 2k+1 in round R, into the
		// left edge of the target match.
		const connectors: string[] = [];
		for (let r = 1; r < rounds.length; r++) {
			rounds[r].matches.forEach((_target, kIdx) => {
				const targetCenter = centersByRound[r][kIdx];
				if (targetCenter == null) return;
				const targetLeft = r * (MATCH_W + COL_GAP);
				const sourceRight = (r - 1) * (MATCH_W + COL_GAP) + MATCH_W;
				const midX = (sourceRight + targetLeft) / 2;
				for (const fk of [2 * kIdx, 2 * kIdx + 1]) {
					const sourceCenter = centersByRound[r - 1]?.[fk];
					if (sourceCenter == null) continue;
					connectors.push(
						`M ${sourceRight} ${sourceCenter} L ${midX} ${sourceCenter} L ${midX} ${targetCenter} L ${targetLeft} ${targetCenter}`,
					);
				}
			});
		}

		const width = rounds.length * MATCH_W + (rounds.length - 1) * COL_GAP;
		const height = r1Count * cell - R1_GAP; // last row doesn't need trailing gap

		return { matches: positions, connectors, width, height };
	});
</script>

{#if bracket.rounds.length === 0}
	<p class="empty">The championship bracket hasn't started yet.</p>
{:else}
	<div class="bracket-scroll">
		<div
			class="bracket"
			style:width="{layout.width}px"
			style:height="{layout.height + 32}px"
		>
			<div class="round-headers" style:width="{layout.width}px">
				{#each fullRounds as round, i (round.round_id)}
					<div
						class="round-header"
						style:left="{i * (MATCH_W + COL_GAP)}px"
						style:width="{MATCH_W}px"
					>
						{roundTitle(round.round_number, fullRounds.length)}
					</div>
				{/each}
			</div>

			<div class="canvas" style:height="{layout.height}px">
				<svg
					class="connectors"
					viewBox="0 0 {layout.width} {layout.height}"
					preserveAspectRatio="none"
					style:width="{layout.width}px"
					style:height="{layout.height}px"
					aria-hidden="true"
				>
					{#each layout.connectors as d, i (i)}
						<path {d} class="connector" />
					{/each}
				</svg>

				{#each layout.matches as m (m.match_id)}
					<!-- Both real matches and synthesized placeholder cells render as
					     anchors so admins can open the match popover from either. The
					     popover detects placeholders by match_id and renders a
					     stripped-down preview (no map / no retro / no upload; the
					     substitute pencil stays live on resolved feeder sides). -->
					<div
						class="match-frame"
						class:placeholder={m.is_placeholder}
						style:left="{m.left}px"
						style:top="{m.top}px"
						style:width="{MATCH_W}px"
						style:height="{MATCH_H}px"
					>
						<div class="round-label font-mono">
							{roundTitle(m.round_index + 1, fullRounds.length)}
						</div>
						<BracketMatchCard
							match={m}
							displayStatus={m.display_status}
							liveLabels={liveLabelBySlot}
							liveAvatars={liveAvatarBySlot}
							{mapPool}
							{distinguishing}
							{tournamentSlug}
							{onMatchClick}
							placeholder={m.is_placeholder}
						/>
					</div>
				{/each}
			</div>
		</div>
	</div>
{/if}

<style>
	.empty {
		color: rgb(var(--color-tan));
		opacity: 0.7;
		font-size: 0.875rem;
	}

	.bracket-scroll {
		overflow-x: auto;
		padding-bottom: 0.125rem;
	}

	.bracket {
		position: relative;
		/* Center within the scroll container when it fits; margins collapse to 0
		   and it scrolls from the left when wider than the view. */
		margin-inline: auto;
	}

	.round-headers {
		position: relative;
		height: 1.75rem;
		margin-bottom: 0.25rem;
	}

	.round-header {
		position: absolute;
		top: 0;
		color: rgb(var(--color-tan));
		opacity: 0.75;
		font-size: 0.75rem;
		font-weight: 700;
		text-transform: uppercase;
		letter-spacing: 0.05em;
		padding: 0 0.25rem 0.25rem;
		border-bottom: 1px solid rgb(var(--color-tan-light) / 0.15);
	}

	.canvas {
		position: relative;
	}

	.connectors {
		position: absolute;
		inset: 0;
		pointer-events: none;
	}

	.connector {
		fill: none;
		stroke: rgb(var(--color-tan-light) / 0.25);
		stroke-width: 1.5;
	}

	/* The one-match counterpart of SwissFlowBracket's record bucket, so a card
	   sits on the same raised surface in both brackets. The 1fr row stretches
	   the card to fill the fixed frame under its label. */
	.match-frame {
		position: absolute;
		display: grid;
		grid-template-rows: auto 1fr;
		row-gap: 0.25rem;
		padding: 0.4rem 0.5rem;
		background-color: rgb(var(--color-surface-raised));
		border: 1px solid rgb(var(--color-tan-light) / 0.08);
		border-radius: 0.375rem;
	}

	/* A placeholder stands in for a round the backend hasn't generated yet.
	   Its dashed frame marks it as not yet live; the card flattens itself
	   (BracketMatchCard's placeholder). It stays clickable: the popover opens
	   in preview mode so admins can substitute a resolved feeder ahead of the
	   round being generated. */
	/* SwissFlowBracket's .record-label, naming the round instead. */
	.round-label {
		color: rgb(var(--color-tan));
		font-size: 0.7rem;
		font-weight: 700;
		opacity: 0.6;
	}

	.match-frame.placeholder {
		border-style: dashed;
		border-color: rgb(var(--color-tan-light) / 0.12);
	}
</style>
