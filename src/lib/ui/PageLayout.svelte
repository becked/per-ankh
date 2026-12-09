<script lang="ts">
	// The width a page's content is laid out in: one of the tracks, the named
	// grid lines `.page-tracks` in src/app.css defines.
	//
	//   wide  data views at the width the app's layouts were drawn for (96rem),
	//         centred. A page whose sections should not grow past it stays
	//         here.
	//   full  up to 120rem, centred, for a page whose sections use the extra
	//         width of a wide display, by stretching or with a layout of their
	//         own.
	//
	// `track` picks it for every child. A section with a layout of its own for
	// the extra width keys it off a size container. That is either the `page`
	// container this grid also is (`@wide/page:` in Tailwind) or a closer
	// `@container` (`@wide:`). A chart grid (CHART_GRID_CLASS) needs neither,
	// because it fits its columns to its own width. A route skeleton uses this
	// component with its page's track, so it matches the page at every width.
	import type { Snippet } from "svelte";

	let {
		track = "wide",
		class: className = "",
		children,
	}: {
		track?: "wide" | "full";
		class?: string;
		children: Snippet;
	} = $props();
</script>

<div class="page-tracks {className}" data-track={track}>
	{@render children()}
</div>
