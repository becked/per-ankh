<script lang="ts">
	// The width a page's content is laid out in: one of the tracks, the named
	// grid lines `.page-tracks` in src/app.css defines.
	//
	//   wide  data views at the width the app's layouts were drawn for (96rem),
	//         centred. A page with no wide-screen layout stays here.
	//   full  the whole width inside the page gutters, for a page whose
	//         layout uses the extra width of a wide display.
	//
	// `track` picks it for every child. A page on `full` gives each section a
	// layout for the extra width, usually from the `page` container this grid
	// also is (`@wide/page:` in Tailwind). A route skeleton uses this component
	// with its page's track, so it matches the page at every width.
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
