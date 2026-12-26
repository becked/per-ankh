<script lang="ts">
	// The championship matches a signed-in viewer can still predict, as one slim
	// row in home's callout, under their next match. It names as many as fit on
	// one line and counts the rest.
	import { resolve } from "$app/paths";
	import type { TournamentMatch } from "$lib/api-cloud";
	import { FEATURED_TOURNAMENT_SLUG } from "$lib/tournament/featured";
	import type { SlotMaps } from "$lib/tournament/slot-identity";
	import { plural } from "$lib/utils/formatting";
	import MatchupNames from "./MatchupNames.svelte";

	let {
		predictions,
		slots,
	}: {
		// Soonest lock first, and never empty.
		predictions: TournamentMatch[];
		slots: SlotMaps;
	} = $props();

	// gap-x-1.5, the space between two items.
	const GAP_PX = 6;

	let lineWidth = $state(0);
	let moreWidth = $state(0);
	const itemWidths: number[] = $state([]);

	// How many matches fit. All of them until the line is measured, when it
	// clips. The first is always named, and shortens its names if it has to.
	const fitCount = $derived.by(() => {
		if (lineWidth === 0) return predictions.length;
		let used = 0;
		let fitWithMore = 0;
		for (let i = 0; i < predictions.length; i++) {
			// Each width is rounded, so allow a pixel for it.
			used += (itemWidths[i] ?? 0) + 1 + (i > 0 ? GAP_PX : 0);
			if (used + GAP_PX + moreWidth <= lineWidth) fitWithMore = i + 1;
		}
		return used <= lineWidth ? predictions.length : Math.max(1, fitWithMore);
	});
	const named = $derived(predictions.slice(0, fitCount));
	const more = $derived(predictions.length - named.length);
</script>

{#snippet matchup(match: TournamentMatch, i: number)}
	<div class="flex items-center gap-x-1.5 font-semibold">
		<MatchupNames {match} {slots} />
		{#if i < predictions.length - 1}
			<span aria-hidden="true">·</span>
		{/if}
	</div>
{/snippet}

<a
	href={resolve("/tournaments/[slug]/predictions", {
		slug: FEATURED_TOURNAMENT_SLUG,
	})}
	class="group block px-4 py-3"
>
	<h2 class="text-base font-bold text-gray-200 group-hover:text-orange">
		{plural(predictions.length, "match", "matches")} to predict
	</h2>
	<div class="relative mt-1 text-sm text-tan" bind:clientWidth={lineWidth}>
		<!-- Every match at its full width, to measure what fits. -->
		<div
			class="invisible absolute inset-x-0 flex h-0 overflow-hidden"
			aria-hidden="true"
		>
			{#each predictions as match, i (match.match_id)}
				<div class="shrink-0" bind:offsetWidth={itemWidths[i]}>
					{@render matchup(match, i)}
				</div>
			{/each}
			<span class="shrink-0 whitespace-nowrap" bind:offsetWidth={moreWidth}
				>and {predictions.length} more</span
			>
		</div>
		<ul class="flex gap-x-1.5 overflow-hidden">
			{#each named as match, i (match.match_id)}
				<li class={named.length === 1 ? "min-w-0" : "shrink-0"}>
					{@render matchup(match, i)}
				</li>
			{/each}
			{#if more > 0}
				<li class="shrink-0 whitespace-nowrap">and {more} more</li>
			{/if}
		</ul>
	</div>
</a>
