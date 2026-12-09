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
	// ellipsize). MATCH_H fits the round label plus a card with both player
	// rows, the map row and the status chip.
	const MATCH_H = 122;
	const R1_GAP = 16; // extra vertical gap between adjacent R1 matches

	// Column geometry per layout. The vertical layout's card is
	// SwissFlowBracket's round-column width. The two-sided layout narrows the
	// card and the gap so a 32-seat bracket's nine columns fit the full page
	// track at 1920 wide.
	type Geometry = { matchW: number; colGap: number };
	const VERTICAL: Geometry = { matchW: 192, colGap: 64 };
	const TWO_SIDED: Geometry = { matchW: 168, colGap: 40 };

	// The widest the bracket can be drawn without scrolling sideways: the full
	// page track's 120rem (`.page-tracks`, src/app.css), less the championship
	// panel's 1rem padding on each side (routes/tournaments/[slug]/+page.svelte).
	const MAX_BRACKET_W = 1888;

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

	type Box = { left: number; top: number; centerY: number };

	type BracketLayout = {
		matchW: number;
		// Indexed like fullRounds: boxes[roundIndex][matchIndex].
		boxes: Box[][];
		connectors: string[];
		// One per column, left to right.
		headers: { title: string; left: number }[];
		width: number;
		height: number;
	};

	// Positions every match, connector and round header for one layout.
	//
	// Vertical: one column per round, left to right, with all of round 1
	// stacked in the first column.
	//
	// Two-sided: the first half of every round before the final runs left to
	// right from the left edge, and the second half mirrors it from the right
	// edge. The final sits in the middle column. A match's feeders (2k and
	// 2k+1 in the round before) always fall in the same half as the match, so
	// the split needs no reordering.
	function layoutBracket(
		rounds: BracketRoundModel[],
		twoSided: boolean,
		{ matchW, colGap }: Geometry,
	): BracketLayout {
		if (rounds.length === 0) {
			return {
				matchW,
				boxes: [],
				connectors: [],
				headers: [],
				width: 0,
				height: 0,
			};
		}
		const totalRounds = rounds.length;
		const finalIdx = totalRounds - 1;
		const columns = twoSided ? 2 * totalRounds - 1 : totalRounds;
		const colLeft = (col: number) => col * (matchW + colGap);

		// Round-1 matches in the tallest column: all of them in the vertical
		// layout, half in the two-sided one. A final-only bracket has one.
		const r1Count = rounds[0].matches.length;
		const rows = twoSided ? Math.max(1, r1Count / 2) : r1Count;
		// Unit cell = match height + r1 gap, so adjacent R1 matches sit
		// MATCH_H + R1_GAP apart center-to-center. Centers shift up by half
		// the gap so the first frame starts at 0 and the last ends at
		// `height`: an overhang would scroll .bracket-scroll vertically.
		const cell = MATCH_H + R1_GAP;
		const height = rows * cell - R1_GAP; // last row doesn't need trailing gap

		const boxes = rounds.map((round, rIdx) => {
			const span = Math.pow(2, rIdx); // R1 matches per match in this round
			const half = round.matches.length / 2;
			return round.matches.map((_m, kIdx) => {
				let col = rIdx;
				let row = kIdx;
				if (twoSided && rIdx !== finalIdx && kIdx >= half) {
					col = columns - 1 - rIdx;
					row = kIdx - half;
				}
				// The final sits half-way down: level with both semifinals in
				// the two-sided layout, and where the formula puts it anyway in
				// the vertical one.
				const centerY =
					rIdx === finalIdx
						? height / 2
						: (row + 0.5) * span * cell - R1_GAP / 2;
				return { left: colLeft(col), top: centerY - MATCH_H / 2, centerY };
			});
		});

		// Connectors: each match after round 1 takes an elbow path from each
		// of its feeders, out of the feeder's edge that faces it and into its
		// own facing edge.
		const connectors: string[] = [];
		for (let r = 1; r < totalRounds; r++) {
			boxes[r].forEach((target, kIdx) => {
				for (const fk of [2 * kIdx, 2 * kIdx + 1]) {
					const feeder = boxes[r - 1][fk];
					if (feeder == null) continue;
					const fromLeft = feeder.left < target.left;
					const x1 = fromLeft ? feeder.left + matchW : feeder.left;
					const x2 = fromLeft ? target.left : target.left + matchW;
					const midX = (x1 + x2) / 2;
					connectors.push(
						`M ${x1} ${feeder.centerY} L ${midX} ${feeder.centerY} L ${midX} ${target.centerY} L ${x2} ${target.centerY}`,
					);
				}
			});
		}

		// The two-sided right half counts its rounds back down from the final.
		const headers = Array.from({ length: columns }, (_, col) => {
			const rIdx = col < totalRounds ? col : columns - 1 - col;
			return {
				title: roundTitle(rounds[rIdx].round_number, totalRounds),
				left: colLeft(col),
			};
		});

		const width = columns * matchW + (columns - 1) * colGap;

		return { matchW, boxes, connectors, headers, width, height };
	}

	const vertical = $derived(layoutBracket(fullRounds, false, VERTICAL));
	// A two-sided bracket wider than the page can ever give it, 64 seats and
	// up, keeps the vertical layout on wide displays too. `twoSided` is then
	// the vertical layout, so the CSS switch picks the same positions at
	// every size.
	const twoSided = $derived.by(() => {
		const layout = layoutBracket(fullRounds, true, TWO_SIDED);
		return layout.width <= MAX_BRACKET_W ? layout : vertical;
	});
</script>

{#if bracket.rounds.length === 0}
	<p class="empty">The championship bracket hasn't started yet.</p>
{:else}
	<!-- Both layouts are positioned up front, and the page's `wide` container
	     size picks one in CSS: vertical below it, two-sided at and above it
	     when the bracket fits two-sided.
	     The cards render once and only their position switches, so the page's
	     `[data-match-id]` popover anchor always finds the card on screen, and
	     the server draws the right layout before hydration. -->
	<div class="bracket-scroll">
		<div
			class="bracket w-[var(--vertical-width)] @wide/page:w-[var(--two-sided-width)]"
			style:--vertical-width="{vertical.width}px"
			style:--two-sided-width="{twoSided.width}px"
			style:--vertical-match-w="{vertical.matchW}px"
			style:--two-sided-match-w="{twoSided.matchW}px"
		>
			{@render roundHeaders(vertical, "@wide/page:hidden")}
			{@render roundHeaders(twoSided, "hidden @wide/page:block")}

			<div
				class="canvas h-[var(--vertical-height)] @wide/page:h-[var(--two-sided-height)]"
				style:--vertical-height="{vertical.height}px"
				style:--two-sided-height="{twoSided.height}px"
			>
				{@render connectorPaths(vertical, "@wide/page:hidden")}
				{@render connectorPaths(twoSided, "hidden @wide/page:block")}

				{#each fullRounds as round, rIdx (round.round_id)}
					{#each round.matches as m, kIdx (m.match_id)}
						{@const v = vertical.boxes[rIdx][kIdx]}
						{@const s = twoSided.boxes[rIdx][kIdx]}
						<!-- Both real matches and synthesized placeholder cells render as
						     anchors so admins can open the match popover from either. The
						     popover detects placeholders by match_id and renders a
						     stripped-down preview (no map / no retro / no upload; the
						     substitute pencil stays live on resolved feeder sides). -->
						<div
							class="match-frame left-[var(--vertical-left)] top-[var(--vertical-top)] w-[var(--vertical-match-w)] @wide/page:left-[var(--two-sided-left)] @wide/page:top-[var(--two-sided-top)] @wide/page:w-[var(--two-sided-match-w)]"
							class:placeholder={m.is_placeholder}
							style:--vertical-left="{v.left}px"
							style:--vertical-top="{v.top}px"
							style:--two-sided-left="{s.left}px"
							style:--two-sided-top="{s.top}px"
							style:height="{MATCH_H}px"
						>
							<div class="round-label font-mono">
								{roundTitle(round.round_number, fullRounds.length)}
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
				{/each}
			</div>
		</div>
	</div>
{/if}

<!-- `visibility` holds the classes that show this layout's copy only on its
     side of the `wide` container size. -->
{#snippet roundHeaders(layout: BracketLayout, visibility: string)}
	<div class="round-headers {visibility}">
		{#each layout.headers as header, i (i)}
			<div
				class="round-header"
				style:left="{header.left}px"
				style:width="{layout.matchW}px"
			>
				{header.title}
			</div>
		{/each}
	</div>
{/snippet}

{#snippet connectorPaths(layout: BracketLayout, visibility: string)}
	<svg
		class="connectors {visibility}"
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
{/snippet}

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
