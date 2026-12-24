<script lang="ts">
	// The report glyph, a flag. A component so the article page's Report button
	// sits in its icon row as PencilMark, StarMark and TrashMark do, rather
	// than as the one inline SVG there.
	//
	// Sized by the caller (`class`), coloured by `currentColor`, and decorative:
	// every call site is a control that already names itself.
	let { class: className = "h-3.5 w-3.5" }: { class?: string } = $props();
</script>

<svg
	xmlns="http://www.w3.org/2000/svg"
	class={className}
	fill="none"
	viewBox="0 0 24 24"
	stroke="currentColor"
	stroke-width="2"
	aria-hidden="true"
>
	<path
		stroke-linecap="round"
		stroke-linejoin="round"
		d="M3 3v1.5M3 21v-6m0 0 2.77-.693a9 9 0 0 1 6.208.682l.108.054a9 9 0 0 0 6.086.71l3.114-.732a48.524 48.524 0 0 1-.005-10.499l-3.11.732a9 9 0 0 1-6.085-.711l-.108-.054a9 9 0 0 0-6.208-.682L3 4.5M3 15V4.5"
	/>
</svg>
