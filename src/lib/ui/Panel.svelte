<script lang="ts">
	// Titled section chrome: lifts a group of cards off the page background.
	// `surface` sits between the page (`blue-gray`) and the `surface-raised`
	// cards inside, so the panel reads as a tray the cards rest on. Placement —
	// grid order/span, or `flex flex-col` when a child has to stretch to the
	// panel's height — comes from the caller via `class`, because the panel is
	// the grid item wherever it's used. A recessed box inside one is PanelInset,
	// which is where a heading glyph lives now.
	import type { Snippet } from "svelte";

	let {
		title,
		class: className = "",
		children,
	}: {
		title: string;
		class?: string;
		children: Snippet;
	} = $props();
</script>

<!-- PanelSkeleton ($lib/ui/PanelSkeleton.svelte) draws this card in the route
     skeletons. Update it when this layout changes. -->
<section class="rounded-lg bg-surface p-3 {className}">
	<h2 class="mb-3 text-base font-bold text-tan">{title}</h2>
	{@render children()}
</section>
