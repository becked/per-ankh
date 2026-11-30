<script lang="ts">
	// A Panel before its content lands, for the route skeletons (#397): the same
	// bg-surface card and padding, with a bar where the title goes. The bar sits
	// in a row as tall as Panel's text-base h2 line, so the skeleton is as tall
	// as the panel that replaces it.
	import type { Snippet } from "svelte";

	let {
		class: className = "",
		children,
	}: { class?: string; children: Snippet } = $props();
</script>

<div class="rounded-lg bg-surface p-3 {className}">
	<div class="mb-3 flex h-6 items-center">
		<span class="h-4 w-32 rounded bg-surface-raised"></span>
	</div>
	{@render children()}
</div>
