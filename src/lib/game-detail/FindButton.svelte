<script lang="ts">
	// Opens the "Find in this game" dialog (GameFind). The caller shapes it like
	// the controls beside it, such as the analysis view's tabs.
	import SearchMark from "$lib/ui/SearchMark.svelte";

	let {
		onclick,
		class: className,
	}: {
		onclick: () => void;
		class: string;
	} = $props();
</script>

<button
	type="button"
	class={className}
	aria-haspopup="dialog"
	aria-keyshortcuts="/"
	{onclick}
>
	<span class="flex w-5 flex-none justify-center">
		<SearchMark class="h-4 w-4" />
	</span>
	Find in this game
	<!-- Hidden from screen readers, which get aria-keyshortcuts. -->
	<kbd
		class="flex h-5 w-5 flex-none items-center justify-center rounded border border-border-subtle font-sans text-xs text-muted pointer-coarse:hidden"
		aria-hidden="true">/</kbd
	>
</button>
