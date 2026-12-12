<script lang="ts">
	import type { BracketResponse, MapPoolEntry } from "$lib/api-cloud";
	import BracketMatchCard from "$lib/tournament/BracketMatchCard.svelte";
	import {
		championshipLiveSlots,
		championshipRounds,
		roundTitle,
		type BracketRoundModel,
	} from "$lib/tournament/championship-rounds";
	import { distinguishingOptions } from "$lib/tournament/map-script-options";
	import {
		BRACKET_FRAME_CLASS,
		BRACKET_PLACEHOLDER_FRAME_CLASS,
	} from "$lib/ui/classes";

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
	// ellipsize). MATCH_H fits a card with both player rows, the map row and
	// the status chip. A placeholder has no map, status or match number, so
	// its frame only fits the two player rows.
	const MATCH_H = 122;
	const PLACEHOLDER_H = 70;
	const R1_GAP = 16; // extra vertical gap between adjacent R1 matches

	// The two-sided layout's final sits above the semifinals, under its own
	// label: FINAL_GAP clears the connector rising to it from between the
	// semifinals, and FINAL_LABEL_H is the label's height, the same as a
	// round header's.
	const FINAL_GAP = 32;
	const FINAL_LABEL_H = 28;

	// Column geometry per layout. The vertical layout's card is
	// SwissFlowBracket's round-column width. The two-sided layout's card and
	// gap make a 32-seat bracket's eight columns exactly MAX_BRACKET_W wide.
	type Geometry = { matchW: number; colGap: number };
	const VERTICAL: Geometry = { matchW: 192, colGap: 64 };
	const TWO_SIDED: Geometry = { matchW: 201, colGap: 40 };

	// The widest the bracket can be drawn without scrolling sideways: the full
	// page track's 120rem (`.page-tracks`, src/app.css), less the championship
	// panel's 1rem padding on each side (routes/tournaments/[slug]/+page.svelte).
	const MAX_BRACKET_W = 1888;

	const live = $derived(championshipLiveSlots(bracket));
	const liveLabelBySlot = $derived(live.labels);
	const liveAvatarBySlot = $derived(live.avatars);

	const fullRounds = $derived(championshipRounds(bracket));

	type Box = {
		left: number;
		top: number;
		width: number;
		height: number;
		centerY: number;
	};

	type BracketLayout = {
		matchW: number;
		// Boxes, connectors and headers are laid out in px at `width`. A fluid
		// layout writes its horizontal values as shares of that width, so it
		// shrinks with the panel; the vertical layout keeps px and scrolls.
		fluid: boolean;
		// Indexed like fullRounds: boxes[roundIndex][matchIndex].
		boxes: Box[][];
		connectors: string[];
		// One per column, left to right.
		headers: { title: string; left: number }[];
		// The two-sided final's label, which takes the place of its column
		// header.
		finalLabel: { left: number; top: number; width: number } | null;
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
	// edge, so the semifinals face each other across the middle gap. A
	// match's feeders (2k and 2k+1 in the round before) always fall in the
	// same half as the match, so the split needs no reordering. The final
	// sits above the semifinals, as wide as both and the gap between them. It
	// needs at least two rounds.
	function layoutBracket(
		rounds: BracketRoundModel[],
		twoSided: boolean,
		{ matchW, colGap }: Geometry,
	): BracketLayout {
		if (rounds.length === 0) {
			return {
				matchW,
				fluid: twoSided,
				boxes: [],
				connectors: [],
				headers: [],
				finalLabel: null,
				width: 0,
				height: 0,
			};
		}
		const totalRounds = rounds.length;
		const finalIdx = totalRounds - 1;
		const columns = twoSided ? 2 * finalIdx : totalRounds;
		const colLeft = (col: number) => col * (matchW + colGap);
		const width = columns * matchW + (columns - 1) * colGap;

		// Round-1 matches in the tallest column: all of them in the vertical
		// layout, half in the two-sided one. A final-only bracket has one.
		const r1Count = rounds[0].matches.length;
		const rows = twoSided ? Math.max(1, r1Count / 2) : r1Count;
		// Unit cell = match height + r1 gap, so adjacent R1 matches sit
		// MATCH_H + R1_GAP apart center-to-center. Centers shift up by half
		// the gap so the first full frame starts at 0 and the last ends at
		// the bottom: an overhang would scroll .bracket-scroll vertically.
		const cell = MATCH_H + R1_GAP;
		const roundsHeight = rows * cell - R1_GAP; // last row doesn't need trailing gap

		// Every box is placed by its centre, so a compact placeholder only
		// changes its own top and height, and connectors still meet it.
		const boxes: Box[][] = rounds.map((round, rIdx) => {
			const span = Math.pow(2, rIdx); // R1 matches per match in this round
			const half = round.matches.length / 2;
			return round.matches.map((m, kIdx) => {
				const height = m.is_placeholder ? PLACEHOLDER_H : MATCH_H;
				let col = rIdx;
				let row = kIdx;
				if (twoSided && kIdx >= half) {
					col = columns - 1 - rIdx;
					row = kIdx - half;
				}
				const centerY = (row + 0.5) * span * cell - R1_GAP / 2;
				return {
					left: colLeft(col),
					top: centerY - height / 2,
					width: matchW,
					height,
					centerY,
				};
			});
		});

		let height = roundsHeight;
		let finalLabel: BracketLayout["finalLabel"] = null;
		if (twoSided) {
			// The final spans the two semifinal columns, ending FINAL_GAP above
			// the taller semifinal frame. A small bracket has no room above its
			// semifinals, so everything moves down by what the final and its
			// label are short of.
			const semis = boxes[finalIdx - 1];
			const final = rounds[finalIdx].matches[0];
			const finalH = final.is_placeholder ? PLACEHOLDER_H : MATCH_H;
			const semisTop = Math.min(...semis.map((b) => b.top));
			const finalTop = semisTop - FINAL_GAP - finalH;
			const shift = Math.max(0, FINAL_LABEL_H - finalTop);
			for (const round of boxes) {
				for (const b of round) {
					b.top += shift;
					b.centerY += shift;
				}
			}
			height += shift;
			const left = colLeft(finalIdx - 1);
			const finalWidth = 2 * matchW + colGap;
			boxes[finalIdx] = [
				{
					left,
					top: finalTop + shift,
					width: finalWidth,
					height: finalH,
					centerY: finalTop + shift + finalH / 2,
				},
			];
			finalLabel = {
				left,
				top: finalTop + shift - FINAL_LABEL_H,
				width: finalWidth,
			};
		}

		// Connectors: each match after round 1 takes an elbow path from each
		// of its feeders, out of the feeder's edge that faces it and into its
		// own facing edge. The two-sided final instead takes one line across
		// the gap between the facing semifinals, and one rising from its
		// middle to the final's bottom edge.
		const connectors: string[] = [];
		const lastElbowRound = twoSided ? finalIdx - 1 : finalIdx;
		for (let r = 1; r <= lastElbowRound; r++) {
			boxes[r].forEach((target, kIdx) => {
				for (const fk of [2 * kIdx, 2 * kIdx + 1]) {
					const feeder = boxes[r - 1][fk];
					if (feeder == null) continue;
					const fromLeft = feeder.left < target.left;
					const x1 = fromLeft ? feeder.left + feeder.width : feeder.left;
					const x2 = fromLeft ? target.left : target.left + target.width;
					const midX = (x1 + x2) / 2;
					connectors.push(
						`M ${x1} ${feeder.centerY} L ${midX} ${feeder.centerY} L ${midX} ${target.centerY} L ${x2} ${target.centerY}`,
					);
				}
			});
		}
		if (twoSided) {
			const [leftSemi, rightSemi] = boxes[finalIdx - 1];
			const final = boxes[finalIdx][0];
			const x1 = leftSemi.left + leftSemi.width;
			const x2 = rightSemi.left;
			const midX = (x1 + x2) / 2;
			connectors.push(
				`M ${x1} ${leftSemi.centerY} L ${x2} ${rightSemi.centerY}`,
				`M ${midX} ${leftSemi.centerY} L ${midX} ${final.top + final.height}`,
			);
		}

		// The two-sided right half counts its rounds back down to the
		// semifinal. The final has its own label in place of a column.
		const headers = Array.from({ length: columns }, (_, col) => {
			const rIdx = twoSided && col >= finalIdx ? columns - 1 - col : col;
			return {
				title: roundTitle(rounds[rIdx].round_number, totalRounds),
				left: colLeft(col),
			};
		});

		return {
			matchW,
			fluid: twoSided,
			boxes,
			connectors,
			headers,
			finalLabel,
			width,
			height,
		};
	}

	const vertical = $derived(layoutBracket(fullRounds, false, VERTICAL));
	// A two-sided bracket wider than the page can ever give it, 64 seats and
	// up, keeps the vertical layout on wide displays too, and so does a
	// final-only bracket, which has no semifinals to put the final above.
	// `twoSided` is then the vertical layout, so the CSS switch picks the
	// same positions at every size.
	const twoSided = $derived.by(() => {
		if (fullRounds.length < 2) return vertical;
		const layout = layoutBracket(fullRounds, true, TWO_SIDED);
		return layout.width <= MAX_BRACKET_W ? layout : vertical;
	});

	// A horizontal position or size in a layout: a share of its width when
	// it is fluid, px when it is not.
	function x(layout: BracketLayout, px: number): string {
		return layout.fluid ? `${(px / layout.width) * 100}%` : `${px}px`;
	}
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
			class="bracket w-[var(--vertical-width)] @wide/page:w-[var(--two-sided-width)] @wide/page:max-w-[var(--two-sided-max-width)]"
			style:--vertical-width="{vertical.width}px"
			style:--two-sided-width={twoSided.fluid ? "100%" : `${twoSided.width}px`}
			style:--two-sided-max-width="{twoSided.width}px"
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

				{#if twoSided.finalLabel}
					<div
						class="round-header final-label hidden @wide/page:block"
						style:left={x(twoSided, twoSided.finalLabel.left)}
						style:top="{twoSided.finalLabel.top}px"
						style:width={x(twoSided, twoSided.finalLabel.width)}
					>
						{roundTitle(
							fullRounds[fullRounds.length - 1].round_number,
							fullRounds.length,
						)}
					</div>
				{/if}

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
							class="match-frame {m.is_placeholder
								? BRACKET_PLACEHOLDER_FRAME_CLASS
								: BRACKET_FRAME_CLASS} left-[var(--vertical-left)] top-[var(--vertical-top)] w-[var(--vertical-w)] @wide/page:left-[var(--two-sided-left)] @wide/page:top-[var(--two-sided-top)] @wide/page:w-[var(--two-sided-w)]"
							style:--vertical-left={x(vertical, v.left)}
							style:--vertical-top="{v.top}px"
							style:--vertical-w={x(vertical, v.width)}
							style:--two-sided-left={x(twoSided, s.left)}
							style:--two-sided-top="{s.top}px"
							style:--two-sided-w={x(twoSided, s.width)}
							style:height="{v.height}px"
						>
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
								filled={false}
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
				style:left={x(layout, header.left)}
				style:width={x(layout, layout.matchW)}
			>
				{header.title}
			</div>
		{/each}
	</div>
{/snippet}

<!-- The SVG stretches to the bracket's width with the cards, so a fluid
     layout's connectors keep meeting the card edges. -->
{#snippet connectorPaths(layout: BracketLayout, visibility: string)}
	<svg
		class="connectors {visibility}"
		viewBox="0 0 {layout.width} {layout.height}"
		preserveAspectRatio="none"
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
		width: 100%;
		pointer-events: none;
	}

	/* non-scaling-stroke keeps a stretched SVG's vertical segments as thick
	   as its horizontal ones. */
	.connector {
		fill: none;
		stroke: rgb(var(--color-tan-light) / 0.45);
		stroke-width: 1.5;
		vector-effect: non-scaling-stroke;
	}

	/* The one-match counterpart of SwissFlowBracket's record bucket. Both
	   take their surface from BRACKET_FRAME_CLASS. The card inside draws no
	   fill, and the 1fr row stretches it over the fixed frame, so the whole
	   box is its link. */
	.match-frame {
		position: absolute;
		display: grid;
		grid-template-rows: 1fr;
	}

	.final-label {
		height: 1.75rem;
	}
</style>
