<script lang="ts">
	// The header both Global Stats views share: the title and the Charts/Explore
	// tab group centred beneath it. A view's own controls go in its body, not
	// here: /stats puts its facet row under its category tabs (StatsView).
	//
	// One shared component rather than a block on each page, and one with a width
	// of its own. Both bodies are screen-2xl today, but a header laid out inside
	// each page's own container takes the title's left edge from whatever that
	// page is holding itself to, and "Global Stats" jumped between the tabs the
	// last time those two widths differed. Here only the body below changes.
	//
	// The tabs sit centred on a row of their own, the same shape and the same
	// wrapper as the game views in GameHeader: SegmentedNav is a grid of equal
	// columns, so without `w-fit` it would stretch the full row. Both containers
	// are `mx-auto`, so the centre line is the same on both views and the pill
	// doesn't move either.
	//
	// Matched on `page.route.id`, NOT on `page.url.pathname`: during SSR
	// `resolve()` returns a path relative to the page being rendered, so a
	// pathname comparison reads false on the server and the pill would slide into
	// place on hydration instead of landing in the first paint. Route ids are the
	// same string on both sides and are checked against the generated RouteId
	// union, so a renamed route fails svelte-check. Same rule, and the same
	// reason, as the tournament tabs — $lib/tournament/views.ts has the long
	// version. No views module here: two tabs, and nothing but this header names
	// them.
	import { resolve } from "$app/paths";
	import { page } from "$app/state";
	import type { ResolvedPathname, RouteId } from "$app/types";
	import SegmentedNav from "$lib/ui/SegmentedNav.svelte";

	const tabs: { routeId: RouteId; href: ResolvedPathname; label: string }[] = [
		{ routeId: "/stats", href: resolve("/stats"), label: "Charts" },
		{
			routeId: "/stats/explore",
			href: resolve("/stats/explore"),
			label: "Explore",
		},
	];

	// -1 (no match) parks the pill hidden — defensive only: this header renders
	// solely on the two routes it names.
	const activeIndex = $derived(
		tabs.findIndex((tab) => tab.routeId === page.route.id),
	);
</script>

<!-- StatsSkeleton (src/routes/stats/StatsSkeleton.svelte) draws the title and
     the view toggle while a navigation to /stats or /stats/explore is pending.
     Update it when their layout changes. -->
<div class="mx-auto mb-4 flex max-w-screen-2xl flex-col gap-2">
	<h1 class="text-2xl font-bold text-gray-200">Global Stats</h1>

	<div class="mx-auto w-fit">
		<SegmentedNav
			items={tabs.map((tab) => ({ href: tab.href, label: tab.label }))}
			{activeIndex}
			ariaLabel="Global stats views"
		/>
	</div>
</div>
