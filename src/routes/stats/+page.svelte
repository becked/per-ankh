<script lang="ts">
	// /stats — the chart catalog over the whole public corpus. The page is the
	// facet row plus the shared StatsView: every chart here is the same spec
	// the user and tournament surfaces render, which is the point of typing
	// the registry at ChartBundleCore.
	//
	// The bundle is built with focal: "humans", so every human seat counts
	// rather than only an uploader's — both sides of a duel are somebody's
	// game. That is also why the page shows no win-rate or top-nation tile:
	// over an all-humans corpus those read ~50% by construction, and the
	// bundle correctly omits them.

	import { cloudApi } from "$lib/api-cloud";
	import GlobalFacetRow from "$lib/stats/GlobalFacetRow.svelte";
	import StatsHeader from "$lib/stats/StatsHeader.svelte";
	import StatsView from "$lib/stats/StatsView.svelte";
	import type { PageData } from "./$types";
	import PageLayout from "$lib/ui/PageLayout.svelte";

	let { data }: { data: PageData } = $props();

	// The Records tab's own fetch — its payload is not in the bundle, so it is
	// spent when that tab opens rather than on every load of this page.
	//
	// $derived.by reading the selection *eagerly*: that is what gives this a
	// dependency on the facet row. An arrow that read data.slice when called
	// would be a closure this page never rebuilds, and the panel would keep
	// showing the records of the selection you arrived on.
	//
	// All three facets, not just the two that narrow the nation rows: the window
	// is as much a part of which corpus this is, and a facet missing here fails
	// twice over — the request goes out without the param, and the closure it
	// isn't read in never rebuilds, so the panel doesn't even refetch.
	const loadRecords = $derived.by(() => {
		const { slice, nation, period } = data;
		return () => cloudApi.getGlobalRecords({ slice, nation, period });
	});

	// Not displayed — this is the empty-state gate. A selection narrows the
	// games as well as the focal seats, so a facet the corpus has no game for
	// resolves to a bundle with nothing in it rather than to an error.
	const gameCount = $derived(data.bundle.meta.game_count);
</script>

<!-- The facet row belongs to this view, not to the pair: Explore narrows the
     corpus from its own builder, so a slice carried across the tabs would show
     a filter that view never applied. Declared out here because a snippet
     written directly inside PageLayout would be passed to it as a prop. -->
{#snippet facets()}
	<GlobalFacetRow
		slice={data.slice}
		nation={data.nation}
		period={data.period}
	/>
{/snippet}

<!-- StatsSkeleton (./StatsSkeleton.svelte) draws this page while a navigation
     to /stats is pending. Update it when this layout changes. -->
<div class="flex flex-1 overflow-hidden">
	<main class="isolate flex flex-1 flex-col overflow-hidden">
		<div class="flex-1 overflow-y-auto px-4 pb-8 pt-4">
			<PageLayout track="full">
				<StatsHeader />

				{#if gameCount === 0}
					<!-- No tabs to sit under, so the row leads the empty state. It is
					     the only way out of a selection that matched nothing. -->
					<div class="mb-4 flex justify-end">{@render facets()}</div>
					<p class="p-8 text-center italic text-tan opacity-60">
						No public games match this selection yet.
					</p>
				{:else}
					<!-- The facet row is this page's nation control, so the
					     per-nation panels drop their own. -->
					<StatsView
						bundle={data.bundle}
						{loadRecords}
						showNationSelect={false}
						countLabel="Players"
						controls={facets}
					/>
				{/if}
			</PageLayout>
		</div>
	</main>
</div>
