<script lang="ts" module>
	import { deferred } from "$lib/deferred.svelte";

	// The dialog and everything it lists, fetched when first opened.
	const FIND_DIALOG = deferred(() =>
		import("./FindDialog.svelte").then((module) => module.default),
	);
</script>

<script lang="ts">
	// The "Find in this game" row, the first of the analysis view's tab bar, or
	// of its list of tabs on a phone. A button: the typing happens in the dialog
	// it opens, which `/` opens too. The caller shapes it like the tabs it leads.
	import type { FullGameData } from "$lib/parser/types";
	import ChunkFallback from "$lib/ui/ChunkFallback.svelte";
	import SearchMark from "$lib/ui/SearchMark.svelte";
	import type { FindTarget } from "./game-tabs.svelte";
	import type { DetailPlayer } from "./helpers";

	let {
		game,
		players,
		onPick,
		class: className,
	}: {
		game: FullGameData;
		players: DetailPlayer[];
		onPick: (target: FindTarget) => void; // eslint-disable-line no-unused-vars -- callback type signature
		class: string;
	} = $props();

	let open = $state(false);
	const FindDialog = $derived(FIND_DIALOG.value);

	function openDialog(): void {
		FIND_DIALOG.start();
		open = true;
	}

	// Every dialog in the app is one of these while it is open.
	const OPEN_DIALOG = 'dialog[open], [role="dialog"], [role="alertdialog"]';

	function isTyping(target: EventTarget | null): boolean {
		return (
			target instanceof HTMLElement &&
			(target.isContentEditable ||
				target.closest("input, textarea, select") !== null)
		);
	}

	function handleKeydown(e: KeyboardEvent): void {
		if (e.key !== "/" || e.defaultPrevented) return;
		if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
		if (isTyping(e.target) || document.querySelector(OPEN_DIALOG)) return;
		e.preventDefault();
		openDialog();
	}
</script>

<svelte:window onkeydown={handleKeydown} />

<button
	type="button"
	class={className}
	aria-haspopup="dialog"
	aria-keyshortcuts="/"
	onclick={openDialog}
>
	<span class="flex w-5 flex-none justify-center">
		<SearchMark class="h-4 w-4" />
	</span>
	Find in this game
</button>

{#if FindDialog}
	<FindDialog {game} {players} bind:open {onPick} />
{:else if open && FIND_DIALOG.failed}
	<div class="p-3">
		<ChunkFallback failed message="Search didn't load." />
	</div>
{/if}
