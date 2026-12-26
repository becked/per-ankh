<script lang="ts">
	// Titled section chrome: lifts a group of cards off the page background.
	// `surface` sits between the page (`blue-gray`) and the `surface-raised`
	// cards inside, so the panel reads as a tray the cards rest on. Placement —
	// grid order/span, or `flex flex-col` when a child has to stretch to the
	// panel's height — comes from the caller via `class`, because the panel is
	// the grid item wherever it's used. A recessed box inside one is PanelInset,
	// which is where a heading glyph lives now.
	import type { Snippet } from "svelte";
	import { COARSE_TAP_TARGET } from "$lib/ui/classes";

	let {
		title,
		link,
		action,
		class: className = "",
		children,
	}: {
		title: string;
		// A link at the right end of the title row, to the page that holds the
		// whole of what the panel shows. `href` is a resolve() result.
		link?: { label: string; href: string };
		// A button in the link's place and style, for a panel whose header starts
		// something instead of opening a page. A panel takes one or the other.
		action?: { label: string; onclick: () => void; disabled?: boolean };
		class?: string;
		children: Snippet;
	} = $props();

	const HEADER_LINK = `shrink-0 text-sm font-semibold text-orange hover:underline ${COARSE_TAP_TARGET}`;
</script>

<!-- PanelSkeleton ($lib/ui/PanelSkeleton.svelte) draws this card in the route
     skeletons. Update it when this layout changes. -->
<section class="rounded-lg bg-surface p-3 {className}">
	{#if link || action}
		<div class="mb-3 flex items-baseline justify-between gap-3">
			<h2 class="min-w-0 text-base font-bold text-tan">{title}</h2>
			{#if link}
				<!-- eslint-disable svelte/no-navigation-without-resolve -- the caller resolves it -->
				<a href={link.href} class={HEADER_LINK}>{link.label}</a>
				<!-- eslint-enable svelte/no-navigation-without-resolve -->
			{:else if action}
				<button
					type="button"
					class="{HEADER_LINK} disabled:opacity-50"
					disabled={action.disabled}
					onclick={action.onclick}>{action.label}</button
				>
			{/if}
		</div>
	{:else}
		<h2 class="mb-3 text-base font-bold text-tan">{title}</h2>
	{/if}
	{@render children()}
</section>
