<script lang="ts">
	// /stats/explore — Explore, the second view of Global Stats: the builder
	// over the catalog, and the rows it returns.
	//
	// The page takes a question two ways, in two panels. The Question panel
	// runs across the top and takes it typed in plain language. Under it are
	// two columns, each on its own half: the Query panel on the left takes it
	// composed in the builder, and the results are on the right. The first
	// becomes the second (AskQuestion). Nothing is asked until "Ask" is
	// pressed, so arriving here costs no read budget and the first thing on
	// screen is an empty builder rather than a number nobody asked for.
	//
	// Both panels render on arrival, and so does the frame the rows sit in —
	// empty, at a height that reads as a waiting table rather than as a seam.
	// The columns and that frame are what the page is, not what a first answer
	// turns it into: the builder doesn't move sideways under the pointer the
	// moment it is used, and the rows land in a box that was already there.
	//
	// A refused selection is drawn in that same box, and so is an answer with
	// no rows. Both are what this query returned, so they belong where the rows
	// would be rather than loose on the panel above an empty frame — and an
	// empty answer that drew nothing at all would leave less on screen than
	// arriving here does.

	import { page } from "$app/state";
	import StatsHeader from "$lib/stats/StatsHeader.svelte";
	import Panel from "$lib/ui/Panel.svelte";
	import AskQuestion from "$lib/query/AskQuestion.svelte";
	import { NO_ROWS_MESSAGE } from "$lib/query/copy";
	import { describeDraft } from "$lib/query/describe";
	import QueryBuilder from "$lib/query/QueryBuilder.svelte";
	import QueryResults from "$lib/query/QueryResults.svelte";
	import PageLayout from "$lib/ui/PageLayout.svelte";
	import { TABLE_FRAME_INSET_CLASS } from "$lib/ui/classes";
	import type { PageData } from "./$types";

	let { data }: { data: PageData } = $props();

	const source = $derived(
		data.catalog.sources.find((s) => s.key === data.result?.source) ?? null,
	);

	// The question box's text for a selection nobody typed a question for.
	// No `source` means nothing has been asked, which is the same test the
	// builder's `asked` makes, so the box stays empty on the bare page.
	const described = $derived(
		page.url.searchParams.get("source") === null
			? ""
			: describeDraft(data.draft, data.catalog),
	);

	// A list of games that the row cap cut short reads as the whole list, so the
	// page says that it isn't. Other groupings are rankings, where a cut is
	// expected.
	const gamesCutOff = $derived(
		data.result?.truncated === true &&
			data.result.columns.some((c) => c.type === "game"),
	);

	// The rows' own frame. QueryResults draws this frame itself once there are
	// rows, so the constant is shared rather than restyled here.
	//
	// It grows to the panel's height so an empty one opens level with the
	// builder's first subpanel and ends level with its last, rather than at a
	// height of its own. The minimum is what the stacked single-column layout
	// falls back on, where the panels are separate grid rows and there is no
	// sibling height to fill.
	const FRAME = `${TABLE_FRAME_INSET_CLASS} min-h-[16rem] flex-1`;

	// The builder's Ask/Reset row, reserved. The Query panel and this panel are
	// grid siblings and stretch together, so a frame that simply filled this
	// one would end level with those buttons — below the last subpanel, which
	// is what the frame is being lined up with. `h-7` is the Ask button
	// (text-xs on py-1.5) and `mt-3` is the gap the builder's column puts above
	// its footer.
	const FOOTER_RESERVE = "mt-3 h-7";
</script>

<!-- StatsSkeleton (src/routes/stats/StatsSkeleton.svelte) draws this page
     while a navigation to /stats/explore is pending. Update it when this
     layout changes. -->
<div class="flex flex-1 overflow-hidden">
	<main class="isolate flex flex-1 flex-col overflow-hidden">
		<div class="flex-1 overflow-y-auto px-4 pb-8 pt-4">
			<PageLayout track="full">
				<StatsHeader />

				<!-- The Question panel sits above the builder it fills: a question
				     asked there lands in the builder's controls as the model read
				     it, where it can be checked and edited before asking again. -->
				<Panel title="Question" class="mb-4">
					<AskQuestion {described} catalog={data.catalog} />
				</Panel>

				<div
					class="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]"
				>
					<Panel title="Query">
						<QueryBuilder catalog={data.catalog} draft={data.draft} />
					</Panel>

					<Panel title="Results" class="flex flex-col">
						{#if data.error}
							<div class="{FRAME} items-center">
								<p class="flex-1 text-center text-sm text-orange">
									{data.error}
								</p>
							</div>
						{:else if data.result && source}
							{#if data.result.rows.length > 0}
								<QueryResults
									result={data.result}
									{source}
									rosters={data.catalog.rosters}
								/>
							{:else}
								<!-- An answer with no rows. QueryResults draws a frame only
							     around a table, so the frame is drawn here instead: a
							     question that matched nothing lands in the same box as
							     one that did, rather than emptying the panel. -->
								<div class="{FRAME} items-center">
									<p
										class="flex-1 text-center text-sm italic text-tan opacity-60"
									>
										{NO_ROWS_MESSAGE}
									</p>
								</div>
							{/if}
						{:else}
							<!-- The frame the rows land in, with nothing in it yet. No copy
						     inside it: a line here would be read as the answer to a
						     question nobody has asked. -->
							<div class={FRAME}></div>
						{/if}
						<div class={FOOTER_RESERVE}>
							{#if gamesCutOff && data.result}
								<p class="text-xs text-tan">
									The list was cut off after {data.result.row_count} rows.
								</p>
							{/if}
						</div>
					</Panel>
				</div>
			</PageLayout>
		</div>
	</main>
</div>
