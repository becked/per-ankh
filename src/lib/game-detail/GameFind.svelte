<script lang="ts" module>
	import { deferred } from "$lib/deferred.svelte";

	// The dialog and everything it lists, fetched when first opened.
	const FIND_DIALOG = deferred(() =>
		import("./FindDialog.svelte").then((module) => module.default),
	);
</script>

<script lang="ts">
	// The "Find in this game" dialog of the analysis view, and the `/` key that
	// opens it. A FindButton opens it too, through `open`.
	import type { FullGameData } from "$lib/parser/types";
	import { toast } from "$lib/ui/toast";
	import type { FindTarget } from "./game-tabs.svelte";
	import type { DetailPlayer } from "./helpers";

	let {
		game,
		players,
		open = $bindable(false),
		onPick,
	}: {
		game: FullGameData;
		players: DetailPlayer[];
		open?: boolean;
		onPick: (target: FindTarget) => void; // eslint-disable-line no-unused-vars -- callback type signature
	} = $props();

	const FindDialog = $derived(FIND_DIALOG.value);

	$effect(() => {
		if (!open) return;
		FIND_DIALOG.start();
		if (FIND_DIALOG.failed) {
			toast.error("Search didn't load. Reload the page to try again.");
			open = false;
		}
	});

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
		open = true;
	}
</script>

<svelte:window onkeydown={handleKeydown} />

{#if FindDialog}
	<FindDialog {game} {players} bind:open {onPick} />
{/if}
