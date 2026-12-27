<script lang="ts">
	// The upload glyph, an arrow out of a tray, for a button that uploads a
	// match's save. The header's Upload button draws a different one.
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
		d="M4 16v2a2 2 0 002 2h12a2 2 0 002-2v-2M12 4v12m0-12l-4 4m4-4l4 4"
	/>
</svg>
