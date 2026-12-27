<script lang="ts">
	// Opens the "Find in this game" dialog (GameFind). It leads the analysis
	// view's tabs, or its list of tabs on a phone, and sits in the pinned bar.
	// The caller shapes it like the controls beside it.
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
</button>
