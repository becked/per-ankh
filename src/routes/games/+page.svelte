<script lang="ts">
	// /games: the featured tournament's latest game, then every public game as
	// the home feed's cards, 20 to a page. A signed-in viewer can switch the list
	// to their own games. GamesSkeleton.svelte beside this file copies its
	// layout, so a change to the outline belongs there too.
	import { goto } from "$app/navigation";
	import { page } from "$app/state";
	import { untrack } from "svelte";
	import RecentSaveCard from "$lib/RecentSaveCard.svelte";
	import SearchInput from "$lib/SearchInput.svelte";
	import FeaturedGameBand from "$lib/games/FeaturedGameBand.svelte";
	import { matchBand } from "$lib/games/featured-band";
	import PageLayout from "$lib/ui/PageLayout.svelte";
	import Panel from "$lib/ui/Panel.svelte";
	import SegmentedSwitch from "$lib/ui/SegmentedSwitch.svelte";
	import Select from "$lib/ui/Select.svelte";
	import type { SelectOption } from "$lib/ui/types";
	import { UrlSearchBox } from "$lib/utils/url-search-box.svelte";
	import {
		gamesPageHref,
		gamesPageNumbers,
		MAP_OPTIONS,
		MODE_OPTIONS,
		NATION_OPTIONS,
		SIZE_OPTIONS,
		SORT_OPTIONS,
	} from "./games-query";
	import type { PageData } from "./$types";

	let { data }: { data: PageData } = $props();

	const user = $derived(page.data.user);
	const query = $derived(data.query);

	const pageCount = $derived(data.pageCount);

	// Writes one parameter and returns to page 1, since the list it numbered is
	// gone. Replaces the history entry, as the profile's Games tab does: a
	// filter change is an edit of the view, not a place to go back to.
	async function setParam(key: string, value: string | null) {
		const next = new URL(page.url);
		if (value === null || value === "") next.searchParams.delete(key);
		else next.searchParams.set(key, value);
		next.searchParams.delete("page");
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- search-param-only update on the current route; URL objects are SvelteKit's documented dynamic-nav API
		await goto(next, { replaceState: true, keepFocus: true, noScroll: true });
	}

	// The header search's last row opens this page with its own q, and this
	// page may already be open: the box takes that q.
	const search = new UrlSearchBox(
		() => query.q ?? null,
		(q) => void setParam("q", q),
	);

	function withAll(label: string, options: readonly SelectOption[]) {
		return [{ value: "", label }, ...options];
	}

	const pageNumbers = $derived(gamesPageNumbers(query.page, pageCount));

	// The page scrolls inside this box, not the window, so a move to another
	// page puts the list's top back in view here. It reads the page number
	// alone, since each load builds a new query. A filter change on page 1
	// keeps the scroll, as setParam's noScroll asks. One made on a later page
	// returns to page 1, and so to the top.
	let scroller: HTMLDivElement | null = $state(null);
	const pageNumber = $derived(query.page);
	$effect(() => {
		void pageNumber;
		untrack(() => scroller?.scrollTo({ top: 0 }));
	});
</script>

<main class="isolate flex flex-1 flex-col overflow-hidden">
	<div bind:this={scroller} class="flex-1 overflow-y-auto px-4 pb-8 pt-4">
		<PageLayout track="full">
			{#if data.featured}
				<FeaturedGameBand
					heading="Latest tournament game"
					{...matchBand(data.featured)}
					game={data.featured.game}
					mapVersion={data.featured.map_version}
					class="mb-4"
				/>
			{/if}

			<Panel title="Games">
				<div class="mb-3 flex flex-wrap items-center gap-2">
					{#if user}
						<SegmentedSwitch
							items={[
								{ key: "everyone", label: "Everyone" },
								{ key: "yours", label: "Yours" },
							]}
							value={query.list}
							onChange={(key) =>
								setParam("list", key === "everyone" ? null : key)}
							ariaLabel="Whose games"
							borderShade="sunken"
							class="w-48"
						/>
					{/if}
					<SearchInput
						bind:value={search.text}
						variant="dark"
						placeholder=""
						clearable
						class="min-w-56 flex-1"
					/>
					<Select
						value={query.mode ?? ""}
						onChange={(v) => setParam("mode", v)}
						options={withAll("All game modes", MODE_OPTIONS)}
						ariaLabel="Filter by game mode"
						class="ml-auto"
					/>
					<Select
						value={query.nation ?? ""}
						onChange={(v) => setParam("nation", v)}
						options={withAll("All nations", NATION_OPTIONS)}
						ariaLabel="Filter by nation"
					/>
					<Select
						value={query.map ?? ""}
						onChange={(v) => setParam("map", v)}
						options={withAll("All maps", MAP_OPTIONS)}
						ariaLabel="Filter by map script"
					/>
					<Select
						value={query.size ?? ""}
						onChange={(v) => setParam("size", v)}
						options={withAll("All sizes", SIZE_OPTIONS)}
						ariaLabel="Filter by map size"
					/>
					<Select
						value={query.sort}
						onChange={(v) => setParam("sort", v === "date_desc" ? null : v)}
						options={SORT_OPTIONS}
						ariaLabel="Sort"
					/>
				</div>

				{#if data.games.length === 0}
					<p class="text-sm text-tan opacity-70">No games match</p>
				{:else}
					<div class="grid grid-cols-1 gap-3 lg:grid-cols-2">
						{#each data.games as game (game.game_id)}
							<RecentSaveCard {game} />
						{/each}
					</div>
				{/if}

				{#if pageCount > 1}
					<!-- eslint-disable svelte/no-navigation-without-resolve -- gamesPageHref() returns a resolve() result with a query string; lint can't see through the call -->
					<nav
						aria-label="Pages"
						class="mt-4 flex flex-wrap items-center justify-center gap-1 text-sm"
					>
						{#each pageNumbers as n, i (n ?? `gap-${i}`)}
							{#if n === null}
								<span class="px-1 text-tan opacity-50" aria-hidden="true"
									>·</span
								>
							{:else}
								<a
									href={gamesPageHref(page.url.searchParams, n)}
									aria-current={n === query.page ? "page" : undefined}
									class="min-w-8 rounded px-2 py-1 text-center font-semibold text-tan transition-colors hover:bg-surface-raised aria-[current=page]:bg-surface-raised aria-[current=page]:text-orange"
								>
									{n}
								</a>
							{/if}
						{/each}
					</nav>
					<!-- eslint-enable svelte/no-navigation-without-resolve -->
				{/if}
			</Panel>
		</PageLayout>
	</div>
</main>
