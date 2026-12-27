<script lang="ts">
	// The magnifier. One path for CopyMark's reason: the search fields and the
	// buttons that open one each held their own copy.
	//
	// Sized by the caller (`class`), coloured by `currentColor`, and decorative:
	// every call site is a control that already names itself.
	let { class: className = "h-4 w-4" }: { class?: string } = $props();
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
		d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"
	/>
</svg>
