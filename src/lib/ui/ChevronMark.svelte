<script lang="ts">
	// The disclosure chevron: it points right, and turns a quarter to point
	// down when `open`. One path for CopyMark's reason: it was hand-pasted into
	// the match popover, the tournament maps panel, the videos page and the
	// Religion tab.
	//
	// Sized and coloured by the caller (`class`), and decorative: the control
	// it sits in names itself and carries `aria-expanded`.
	let {
		open,
		class: className = "h-4 w-4 shrink-0 text-tan opacity-70",
	}: { open: boolean; class?: string } = $props();
</script>

<svg
	xmlns="http://www.w3.org/2000/svg"
	class="{className} transition-transform"
	class:rotate-90={open}
	viewBox="0 0 20 20"
	fill="currentColor"
	aria-hidden="true"
>
	<path
		fill-rule="evenodd"
		d="M7.21 14.77a.75.75 0 010-1.06L10.94 10 7.21 6.29a.75.75 0 111.06-1.06l4.25 4.25a.75.75 0 010 1.06l-4.25 4.25a.75.75 0 01-1.06-.02z"
		clip-rule="evenodd"
	/>
</svg>
