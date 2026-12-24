<script lang="ts">
	// The edit glyph, a pencil over a square. One path for CopyMark's reason:
	// it was hand-pasted into the match popover's map and result controls,
	// and its substitute control and SlotUsernameCell drew a different pencil
	// for the same kind of edit. Also the article page's Edit link.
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
		d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"
	/>
</svg>
