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
		// Indexed like fullRounds: boxes[roundIndex][matchIndex].
		boxes: Box[][];
		connectors: string[];
		// One per column, left to right.
		headers: { title: string; left: number }[];
		width: number;
		height: number;
	};

	const EMPTY_LAYOUT: BracketLayout = {
		boxes: [],
		connectors: [],
		headers: [],
		width: 0,
		height: 0,
	};

	// Unit cell = match height + r1 gap, so adjacent R1 matches sit
	// MATCH_H + R1_GAP apart center-to-center. Centers shift up by half the
	// gap so the first frame starts at 0 and the last ends at the stack's
	// height: an overhang would scroll .bracket-scroll vertically.
	const CELL = MATCH_H + R1_GAP;

	// Center of the row-th match in a column whose matches each span `span`
	// round-1 rows.
	const rowCenter = (row: number, span: number) =>
		(row + 0.5) * span * CELL - R1_GAP / 2;

	// Height of a column of `rows` round-1 matches; the last row doesn't need
	// a trailing gap.
	const stackHeight = (rows: number) => rows * CELL - R1_GAP;

	const colLeft = (col: number) => col * (MATCH_W + COL_GAP);

	const columnsWidth = (columns: number) =>
		columns * MATCH_W + (columns - 1) * COL_GAP;

	const place = (col: number, centerY: number): Box => ({
		left: colLeft(col),
		top: centerY - MATCH_H / 2,
		centerY,
	});

	// Each match after round 1 takes a path from each of its feeders (2k and
	// 2k+1 in the round before). Between columns it is an elbow out of the
	// feeder's side edge that faces the match and into the match's facing
	// side edge. Within the two-sided middle column it is a straight line
	// between the facing top and bottom edges.
	function connectorsFor(boxes: Box[][]): string[] {
		const paths: string[] = [];
		for (let r = 1; r < boxes.length; r++) {
			boxes[r].forEach((target, kIdx) => {
				for (const fk of [2 * kIdx, 2 * kIdx + 1]) {
					const feeder = boxes[r - 1][fk];
					if (feeder == null) continue;
					if (feeder.left === target.left) {
						const x = target.left + MATCH_W / 2;
						const fromAbove = feeder.centerY < target.centerY;
						const y1 = fromAbove ? feeder.top + MATCH_H : feeder.top;
						const y2 = fromAbove ? target.top : target.top + MATCH_H;
						paths.push(`M ${x} ${y1} L ${x} ${y2}`);
						continue;
					}
					const fromLeft = feeder.left < target.left;
					const x1 = fromLeft ? feeder.left + MATCH_W : feeder.left;
					const x2 = fromLeft ? target.left : target.left + MATCH_W;
					const midX = (x1 + x2) / 2;
					paths.push(
						`M ${x1} ${feeder.centerY} L ${midX} ${feeder.centerY} L ${midX} ${target.centerY} L ${x2} ${target.centerY}`,
					);
				}
			});
		}
		return paths;
	}

	// One column per round, left to right, with all of round 1 stacked in the
	// first column.
	function verticalLayout(rounds: BracketRoundModel[]): BracketLayout {
		if (rounds.length === 0) return EMPTY_LAYOUT;
		const boxes = rounds.map((round, rIdx) => {
			const span = 2 ** rIdx; // R1 matches per match in this round
			return round.matches.map((_m, kIdx) =>
				place(rIdx, rowCenter(kIdx, span)),
			);
		});
		return {
			boxes,
			connectors: connectorsFor(boxes),
			headers: rounds.map((round, rIdx) => ({
				title: roundTitle(round.round_number, rounds.length),
				left: colLeft(rIdx),
			})),
			width: columnsWidth(rounds.length),
			height: stackHeight(rounds[0].matches.length),
		};
	}

	// Every round before the semifinal splits in half. The first half runs
	// left to right from the left edge, and the second half mirrors it from
	// the right edge. The middle column stacks the semifinal the left half
	// feeds, the final, and the semifinal the right half feeds, so a 32-seat
	// bracket is seven columns. A match's feeders (2k and 2k+1 in the round
	// before) always fall in the same half as the match, so the split needs no
	// reordering.
	function twoSidedLayout(rounds: BracketRoundModel[]): BracketLayout {
		if (rounds.length === 0) return EMPTY_LAYOUT;
		const totalRounds = rounds.length;
		const finalIdx = totalRounds - 1;
		const semiIdx = totalRounds - 2; // -1 in a final-only bracket
		// Columns per side: one for each round before the semifinal.
		const sideColumns = Math.max(0, semiIdx);
		const middleCol = sideColumns;
		const columns = 2 * sideColumns + 1;

		// The middle column's matches sit a column gap apart, so its
		// connectors are as long as the ones between columns. When the sides
		// are shorter than the middle column (an 8-seat bracket), they are
		// centered on it.
		const middleStep = MATCH_H + COL_GAP;
		const middleHeight = semiIdx >= 0 ? 3 * MATCH_H + 2 * COL_GAP : MATCH_H;
		const sideHeight =
			sideColumns > 0 ? stackHeight(rounds[0].matches.length / 2) : 0;
		const height = Math.max(sideHeight, middleHeight);
		const sideTop = (height - sideHeight) / 2;
		const middle = height / 2;

		const boxes = rounds.map((round, rIdx) => {
			if (rIdx === finalIdx) {
				return round.matches.map(() => place(middleCol, middle));
			}
			if (rIdx === semiIdx) {
				return round.matches.map((_m, kIdx) =>
					place(middleCol, middle + (kIdx === 0 ? -middleStep : middleStep)),
				);
			}
			const span = 2 ** rIdx; // R1 matches per match in this round
			const half = round.matches.length / 2;
			return round.matches.map((_m, kIdx) =>
				kIdx < half
					? place(rIdx, sideTop + rowCenter(kIdx, span))
					: place(columns - 1 - rIdx, sideTop + rowCenter(kIdx - half, span)),
			);
		});

		// The middle column's header names both rounds it holds. The right
		// side counts its rounds back down from the middle.
		const finalTitle = roundTitle(rounds[finalIdx].round_number, totalRounds);
		const middleTitle =
			semiIdx >= 0
				? `${roundTitle(rounds[semiIdx].round_number, totalRounds)} · ${finalTitle}`
				: finalTitle;
		const headers = Array.from({ length: columns }, (_, col) => {
			if (col === middleCol) return { title: middleTitle, left: colLeft(col) };
			const rIdx = col < middleCol ? col : columns - 1 - col;
			return {
				title: roundTitle(rounds[rIdx].round_number, totalRounds),
				left: colLeft(col),
			};
		});

		return {
			boxes,
			connectors: connectorsFor(boxes),
			headers,
			width: columnsWidth(columns),
			height,
		};
	}

	const vertical = $derived(verticalLayout(fullRounds));
	const twoSided = $derived(twoSidedLayout(fullRounds));
</script>

{#if bracket.rounds.length === 0}
	<p class="empty">The championship bracket hasn't started yet.</p>
{:else}
	<!-- Both layouts are positioned up front, and the page's `wide` container
	     size picks one in CSS: vertical below it, two-sided at and above it.
	     The cards render once and only their position switches, so the page's
	     `[data-match-id]` popover anchor always finds the card on screen, and
	     the server draws the right layout before hydration. -->
	<div class="bracket-scroll">
		<div
			class="bracket w-[var(--vertical-width)] @wide/page:w-[var(--two-sided-width)]"
			style:--vertical-width="{vertical.width}px"
			style:--two-sided-width="{twoSided.width}px"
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
							class="match-frame left-[var(--vertical-left)] top-[var(--vertical-top)] @wide/page:left-[var(--two-sided-left)] @wide/page:top-[var(--two-sided-top)]"
							class:placeholder={m.is_placeholder}
							style:--vertical-left="{v.left}px"
							style:--vertical-top="{v.top}px"
							style:--two-sided-left="{s.left}px"
							style:--two-sided-top="{s.top}px"
							style:width="{MATCH_W}px"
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
				style:width="{MATCH_W}px"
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
