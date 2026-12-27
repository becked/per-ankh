<script lang="ts">
	// "Find in this game": every tab with its charts and tables, in columns,
	// until something is typed. Then one list of matches, which the arrow keys
	// and Enter work from the search field. GameFind loads it on demand.
	import { Dialog } from "bits-ui";
	import SearchInput from "$lib/SearchInput.svelte";
	import type { FullGameData } from "$lib/parser/types";
	import { SAFE_AREA_PADDING_CLASS } from "$lib/ui/classes";
	import { createFocusReturn } from "$lib/ui/focus-return";
	import type { FindTarget } from "./game-tabs.svelte";
	import type { DetailPlayer } from "./helpers";
	import { chartGroups, findIndex, searchGroups, tabTop } from "./find-index";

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

	const uid = $props.id();
	const listId = `${uid}-matches`;
	const optionId = (index: number): string => `${uid}-match-${index}`;

	let query = $state("");
	let highlighted = $state(0);
	let list = $state<HTMLElement | null>(null);
	// The page scrolls to a picked result, so closing for one must not send the
	// focus back to where it was.
	let picked = false;
	const focusReturn = createFocusReturn();

	const searching = $derived(query.trim() !== "");
	const charts = $derived(chartGroups(game, players));
	// Derived values are computed when first read, so the index is built on the
	// first search.
	const index = $derived(findIndex(game, players, charts));
	const groups = $derived(searching ? searchGroups(index, query) : []);
	const matches = $derived(groups.flatMap((g) => g.entries));
	const positions = $derived(new Map(matches.map((m, i) => [m.key, i])));

	$effect(() => {
		if (open) {
			query = "";
			picked = false;
		}
	});

	$effect(() => {
		void query;
		highlighted = 0;
		if (list) list.scrollTop = 0;
	});

	function pick(target: FindTarget): void {
		picked = true;
		open = false;
		onPick(target);
	}

	// Focus goes back to where it was and is then cleared: Tab carries on from
	// there, and closing with Escape leaves no focus ring behind. The clearing is
	// deliberate. Don't remove it.
	function handleCloseAutoFocus(e: Event): void {
		if (picked) {
			e.preventDefault();
			return;
		}
		focusReturn.restore(e);
		if (document.activeElement instanceof HTMLElement) {
			document.activeElement.blur();
		}
	}

	function moveTo(position: number): void {
		highlighted = (position + matches.length) % matches.length;
		document
			.getElementById(optionId(highlighted))
			?.scrollIntoView({ block: "nearest" });
	}

	function handleKeydown(e: KeyboardEvent): void {
		if (matches.length === 0 || e.isComposing) return;
		if (e.key === "ArrowDown") moveTo(highlighted + 1);
		else if (e.key === "ArrowUp") moveTo(highlighted - 1);
		else if (e.key === "Enter") pick(matches[highlighted].target);
		else return;
		e.preventDefault();
	}

	// A click with a modifier keeps the browser's own meaning, such as opening
	// the tab's link in a new browser tab.
	function pickTab(e: MouseEvent, target: FindTarget): void {
		if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
		e.preventDefault();
		pick(target);
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Portal>
		<Dialog.Overlay class="fixed inset-0 z-[80] bg-black/70" />
		<!-- One height whatever the search finds, so the dialog doesn't resize
		     while the reader types. -->
		<Dialog.Content
			class="fixed inset-0 z-[81] flex flex-col bg-surface sm:inset-auto sm:left-1/2 sm:top-1/2 sm:h-[min(80vh,42rem)] sm:w-[calc(100vw-2rem)] sm:max-w-5xl sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-lg sm:border-2 sm:border-black {SAFE_AREA_PADDING_CLASS}"
			onOpenAutoFocus={focusReturn.remember}
			onCloseAutoFocus={handleCloseAutoFocus}
		>
			<Dialog.Title class="sr-only">Find in this game</Dialog.Title>
			<div class="flex min-h-0 flex-1 flex-col gap-4 p-4">
				<div class="flex shrink-0 items-center gap-3">
					<SearchInput
						bind:value={query}
						variant="dark"
						placeholder=""
						class="flex-1"
						clearable
						inputProps={{
							onkeydown: handleKeydown,
							"aria-label": "Find in this game",
							role: "combobox",
							"aria-expanded": matches.length > 0,
							"aria-controls": listId,
							"aria-activedescendant":
								matches.length > 0 ? optionId(highlighted) : undefined,
						}}
					/>
					<!-- A phone has no Escape key and no page around the dialog. -->
					<Dialog.Close
						class="text-sm font-bold text-tan transition-colors hover:text-orange sm:hidden"
					>
						Close
					</Dialog.Close>
				</div>

				<div bind:this={list} class="min-h-0 flex-1 overflow-y-auto">
					{#if !searching}
						<nav class="gap-x-6 sm:columns-[13rem]" aria-label="Analysis">
							{#each charts as group (group.id)}
								<div class="mb-4 break-inside-avoid">
									<a
										href="#{group.id}"
										class="block rounded px-2 py-1 text-sm font-bold text-bright transition-colors hover:bg-surface-hover"
										onclick={(e) => pickTab(e, tabTop(group.id))}
										>{group.label}</a
									>
									{#each group.entries as entry (entry.key)}
										<button
											type="button"
											class="block w-full rounded py-1 pl-5 pr-2 text-left text-sm text-tan transition-colors hover:bg-surface-hover"
											onclick={() => pick(entry.target)}>{entry.label}</button
										>
									{/each}
								</div>
							{/each}
						</nav>
					{:else if matches.length === 0}
						<p class="px-2 py-1 text-sm italic text-tan">No matches</p>
					{:else}
						<div id={listId} role="listbox" aria-label="Matches">
							{#each groups as group (group.id)}
								<div role="group" aria-label={group.label} class="mb-3">
									<div
										class="px-2 pb-1 text-[10px] font-bold uppercase tracking-wide text-tan opacity-70"
										aria-hidden="true"
									>
										{group.label}
									</div>
									{#each group.entries as entry (entry.key)}
										{@const position = positions.get(entry.key) ?? 0}
										<!-- pointermove and not mouseenter: scrolling the list with
										     the arrow keys moves rows under a still pointer. -->
										<button
											id={optionId(position)}
											type="button"
											role="option"
											aria-selected={position === highlighted}
											tabindex="-1"
											class="flex w-full flex-wrap items-baseline gap-x-3 rounded px-2 py-1.5 text-left {position ===
											highlighted
												? 'bg-surface-raised'
												: ''}"
											onclick={() => pick(entry.target)}
											onpointermove={() => (highlighted = position)}
										>
											<span class="text-sm font-semibold text-bright"
												>{entry.label}</span
											>
											{#if entry.detail}
												<span class="text-xs text-tan">{entry.detail}</span>
											{/if}
										</button>
									{/each}
								</div>
							{/each}
						</div>
					{/if}
				</div>
			</div>
		</Dialog.Content>
	</Dialog.Portal>
</Dialog.Root>
