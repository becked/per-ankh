<script lang="ts">
	// The question composer: what the corpus is being asked, in the catalog's
	// own words. A selection here is a set of catalog keys and literal values —
	// nothing that reaches the Worker is a column name, which is what lets the
	// compiler on the other end have no injection surface to defend.
	//
	// The draft is local state and the URL is the question. They are separate
	// deliberately: a filter value is typed a character at a time, and a page
	// that navigated on each keystroke would spend a read budget per letter.
	// "Ask" is what makes a draft a question, and it writes the canonical URL —
	// so the address bar, the link somebody pastes and the edge-cache key are
	// one string.

	import { goto } from "$app/navigation";
	import { page } from "$app/state";
	import PanelInset from "$lib/ui/PanelInset.svelte";
	import SegmentedChips from "$lib/ui/SegmentedChips.svelte";
	import Select from "$lib/ui/Select.svelte";
	import { ASK_BTN, COMPACT_BTN } from "$lib/ui/classes";
	import type { SelectGroup, SelectOption } from "$lib/ui/types";
	import FilterList from "./FilterList.svelte";
	import {
		appliedShare,
		canonicalQuery,
		canShowOfTotal,
		defaultFiltersFor,
		emptyDraft,
		filterIsComplete,
		measureLabel,
		SORTS,
		sortLabel,
		type Draft,
		type DraftFilter,
		type QuerySort,
	} from "./selection";
	import type { QueryCatalog } from "./types";

	let { catalog, draft: initial }: { catalog: QueryCatalog; draft: Draft } =
		$props();

	// Writable derived: tracks the load's draft, but stays reassignable so the
	// builder can edit it until the next one arrives. A new draft arriving —
	// the back button walking to another question — replaces whatever was
	// being edited, which is what keeps the controls showing the question the
	// rows below them answer.
	//
	// Every edit below reassigns `draft` whole rather than writing through it.
	// A derived's value is a plain object, not a `$state` proxy, so a property
	// write would change it without telling anything that reads it.
	let draft = $derived<Draft>(structuredClone(initial));

	function patch(next: Partial<Draft>): void {
		draft = { ...draft, ...next };
	}

	const source = $derived(
		catalog.sources.find((s) => s.key === draft.source) ?? catalog.sources[0],
	);

	// The picker's headings, built by walking the catalog in order: sources
	// sharing a group arrive contiguously (pinned in catalog.test.ts), so a
	// run of them is a group and no second ordering lives here. A map keyed by
	// heading would be the drift the wire field exists to prevent — a source
	// added to the catalog would land under no heading and render nowhere.
	const sourceOptions = $derived<SelectGroup[]>(
		catalog.sources.reduce<SelectGroup[]>((groups, s) => {
			const open = groups.at(-1);
			const option = { value: s.key, label: s.label };
			if (open?.heading === s.group) open.options.push(option);
			else groups.push({ heading: s.group, options: [option] });
			return groups;
		}, []),
	);
	const measureOptions = $derived<SelectOption[]>(
		source.measures.map((m) => ({
			value: m.key,
			label: measureLabel(m, source, draft.dimensions),
		})),
	);
	// A grouping already in the draft is offered only in its own picker, so the
	// same column can't be added twice — which the Worker refuses outright.
	const dimensionOptions = (atIndex: number): SelectOption[] =>
		source.dimensions
			.filter(
				(d) =>
					!draft.dimensions.includes(d.key) ||
					draft.dimensions[atIndex] === d.key,
			)
			.map((d) => ({ value: d.key, label: d.label }));
	const ROW_CHOICES = [10, 25, 50, 100, 200];
	// A hand-edited or bookmarked `?limit=` the picker doesn't offer is still
	// the cap the answer was computed at — the Worker is asked with the URL's
	// own params — so the control carries it rather than falling back to the
	// placeholder and reading as though no cap were set.
	const limitOptions = $derived<SelectOption[]>(
		[
			...new Set([
				...ROW_CHOICES.filter((n) => n <= catalog.limits.max_rows),
				draft.limit,
			]),
		]
			.sort((a, b) => a - b)
			.map((n) => ({ value: String(n), label: `${n} rows` })),
	);
	const sortOptions = $derived<SelectOption[]>(
		SORTS.filter(
			// Ordering by a grouping there isn't is not a view — the Worker
			// refuses it, so it is not offered either.
			(s) => s !== "dimension_asc" || draft.dimensions.length > 0,
		).map((s) => ({ value: s, label: sortLabel(s) })),
	);

	const query = $derived(canonicalQuery(draft, catalog));
	// The question the rows below answer. Taken from the draft the load read
	// out of the URL rather than from the URL's own text: a hand-edited or
	// bookmarked link can spell the same question a different way — an
	// explicit `sort=measure_desc` that the canonical form drops — and
	// comparing the strings would call that a pending change.
	const asked = $derived(
		page.url.searchParams.get("source") === null
			? null
			: canonicalQuery(initial, catalog),
	);
	const dirty = $derived(query !== asked);

	const takesShare = $derived(
		source.measures.find((m) => m.key === draft.measure)?.share === true,
	);
	const share = $derived(appliedShare(draft, catalog));
	const incomplete = $derived(
		[...share, ...draft.filters].some(
			(f) =>
				!filterIsComplete(
					f,
					source.filters.find((spec) => spec.key === f.key)?.type,
				),
		) ||
			// The Worker refuses a share measure with no condition. A date row set
			// to "All time" is complete and is no condition.
			(takesShare && !share.some((f) => f.values.length > 0)),
	);

	function setSource(key: string | null): void {
		if (key === null || key === draft.source) return;
		const next = catalog.sources.find((s) => s.key === key);
		if (!next) return;
		// Everything the new source cannot reach goes with it. Keeping a
		// grouping the source has no join for would send a selection the
		// Worker refuses, and silently dropping it at send time would answer a
		// wider question than the controls show.
		const kept = draft.filters.filter((f) =>
			next.filters.some((nf) => nf.key === f.key),
		);
		// The new source's own defaults, for any it doesn't already carry over.
		// Arriving at Players from Games has no human filter to keep, so it is
		// seeded; arriving from Techs researched already has whichever one the
		// reader chose there, including the AI-only form, and that one wins.
		const seeded = defaultFiltersFor(next).filter(
			(d) => !kept.some((f) => f.key === d.key),
		);
		patch({
			source: next.key,
			measure:
				next.measures.find((m) => m.key === draft.measure)?.key ??
				next.measures[0].key,
			dimensions: draft.dimensions.filter((d) =>
				next.dimensions.some((nd) => nd.key === d),
			),
			share: draft.share.filter((f) =>
				next.filters.some((nf) => nf.key === f.key),
			),
			filters: [...kept, ...seeded],
		});
	}

	function addDimension(): void {
		const next = source.dimensions.find(
			(d) => !draft.dimensions.includes(d.key),
		);
		if (next) patch({ dimensions: [...draft.dimensions, next.key] });
	}

	const sameFilters = (a: DraftFilter[], b: DraftFilter[]): boolean =>
		a.length === b.length &&
		a.every(
			(f, i) =>
				f.key === b[i].key &&
				f.op === b[i].op &&
				f.values.length === b[i].values.length &&
				f.values.every((v, j) => v === b[i].values[j]),
		);

	// The draft a visitor with no URL gets: the whole form, source included,
	// with this source's seeded rows still on. The human-seat and recent-window
	// rows are what keep an answer about people and about the game as it is
	// now, so a Reset that cleared them would quietly widen every question
	// asked after it. Dropping either one stays a deliberate edit of its own
	// row.
	const fresh = $derived(emptyDraft(catalog));

	// Reset navigates to the bare path rather than reassigning the draft. The
	// selection IS the URL here, so a draft-only reset would leave the params
	// and the answered question standing while the controls said otherwise —
	// which is the hand-editing of the address bar this button exists to
	// replace. Stripping the search re-runs the load, which hands back
	// `emptyDraft` and a null result, so the rows go with the question.
	async function reset(): Promise<void> {
		const next = new URL(page.url.pathname, page.url);
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- search-param-only update on the current route; URL objects are SvelteKit's documented dynamic-nav API
		await goto(next, { keepFocus: true, noScroll: true });
	}

	// Nothing to put back: no params to strip, and a form already showing the
	// fresh draft. Edits count here even where `dirty` ignores them — a filter
	// row with a column and no value yet is a row Reset takes away.
	const atFresh = $derived(
		page.url.search === "" &&
			draft.source === fresh.source &&
			draft.measure === fresh.measure &&
			draft.dimensions.length === 0 &&
			draft.sort === fresh.sort &&
			draft.limit === fresh.limit &&
			sameFilters(draft.share, fresh.share) &&
			draft.ofTotal === fresh.ofTotal &&
			sameFilters(draft.filters, fresh.filters),
	);

	async function run(): Promise<void> {
		// Built rather than mutated — a URL whose search is assigned after
		// construction is a mutable instance the lint rules refuse.
		const next = new URL(`${page.url.pathname}?${query}`, page.url);
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- search-param-only update on the current route; URL objects are SvelteKit's documented dynamic-nav API
		await goto(next, { keepFocus: true, noScroll: true });
	}
</script>

<!-- StatsSkeleton (src/routes/stats/StatsSkeleton.svelte) draws the five boxes
     and the footer row while a navigation to /stats/explore is pending. Update
     it when this layout changes. -->
<div class="flex flex-col gap-3">
	<PanelInset label="About">
		<Select
			value={draft.source}
			options={sourceOptions}
			onChange={setSource}
			ariaLabel="What the question is about"
		/>
	</PanelInset>

	<PanelInset label="Measure">
		<Select
			value={draft.measure}
			options={measureOptions}
			onChange={(v) => {
				if (v !== null) patch({ measure: v });
			}}
			ariaLabel="What to measure"
		/>
	</PanelInset>

	{#if takesShare}
		<FilterList
			label="In which"
			noun="Condition"
			filters={draft.share}
			{source}
			{catalog}
			onChange={(share) => patch({ share })}
		/>
	{/if}

	<PanelInset label="Grouped by">
		{#snippet action()}
			<button
				type="button"
				class={COMPACT_BTN}
				disabled={draft.dimensions.length >= catalog.limits.max_dimensions ||
					draft.dimensions.length >= source.dimensions.length}
				onclick={addDimension}>+ Grouping</button
			>
		{/snippet}
		{#if draft.dimensions.length > 0}
			<div class="flex flex-wrap items-start gap-2 pl-3">
				{#each draft.dimensions as dim, i (dim)}
					<div class="flex items-center gap-1">
						<Select
							value={dim}
							options={dimensionOptions(i)}
							onChange={(v) => {
								if (v !== null)
									patch({
										dimensions: draft.dimensions.map((d, j) =>
											j === i ? v : d,
										),
									});
							}}
							ariaLabel="Grouping {i + 1}"
						/>
						<button
							type="button"
							class={COMPACT_BTN}
							aria-label="Remove grouping"
							onclick={() =>
								patch({
									dimensions: draft.dimensions.filter((_, j) => j !== i),
								})}>×</button
						>
					</div>
				{/each}
			</div>
		{/if}
	</PanelInset>

	<FilterList
		label="Where"
		noun="Filter"
		filters={draft.filters}
		{source}
		{catalog}
		onChange={(filters) => patch({ filters })}
	/>

	<PanelInset label="Show">
		<div class="flex flex-wrap items-center gap-2">
			<Select
				value={draft.sort}
				options={sortOptions}
				onChange={(v) => {
					if (v !== null) patch({ sort: v as QuerySort });
				}}
				toggleSize
				ariaLabel="Row order"
			/>
			<Select
				value={String(draft.limit)}
				options={limitOptions}
				onChange={(v) => {
					if (v !== null) patch({ limit: Number(v) });
				}}
				toggleSize
				ariaLabel="Row cap"
			/>
			{#if canShowOfTotal(draft, catalog)}
				<SegmentedChips
					items={[{ key: "on", label: "Share of total" }]}
					value={draft.ofTotal ? "on" : null}
					onChange={(v) => patch({ ofTotal: v !== null })}
					ariaLabel="Share of total"
				/>
			{/if}
		</div>
	</PanelInset>

	<!-- Reset stays at the left edge and Ask sits at the right, the far end of
	     the controls it runs: the question is read down the panel and asked at
	     the bottom of it. -->
	<div class="flex items-center justify-between gap-2">
		<button type="button" class={COMPACT_BTN} disabled={atFresh} onclick={reset}
			>Reset</button
		>
		<button
			type="button"
			class={ASK_BTN}
			disabled={incomplete || !dirty}
			onclick={run}>Ask</button
		>
	</div>
</div>
