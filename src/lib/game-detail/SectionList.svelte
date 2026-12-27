<script lang="ts">
	// The analyst view's section list: Search, then every section of the long
	// page with its headings under it. Typing in Search replaces the list with
	// what it finds. GameSections shows it beside the page, or in a panel where
	// the page has no room for it.
	import SearchInput from "$lib/SearchInput.svelte";
	import type { FullGameData } from "$lib/parser/types";
	import type { GameTabId } from "./game-tabs.svelte";
	import type { DetailPlayer } from "./helpers";
	import { searchEntries, searchGroups } from "./section-search";
	import type { GameSection, SectionTarget } from "./tab-blocks";

	let {
		game,
		players,
		sections,
		current,
		onPick,
		class: className = "",
	}: {
		game: FullGameData;
		players: DetailPlayer[];
		sections: GameSection[];
		current: GameTabId;
		onPick: (target: SectionTarget) => void; // eslint-disable-line no-unused-vars -- callback type signature
		class?: string;
	} = $props();

	const RESULT_ID = $props.id();

	let query = $state("");
	let highlighted = $state(0);
	let list = $state<HTMLElement | null>(null);

	const searching = $derived(query.trim() !== "");
	// Derived values are computed when first read, so the index is built from
	// the first search and not on page load.
	const entries = $derived(searchEntries(game, players, sections));
	const groups = $derived(searching ? searchGroups(entries, query) : []);
	const results = $derived(groups.flatMap((g) => g.entries));

	$effect(() => {
		void query;
		highlighted = 0;
		if (list) list.scrollTop = 0;
	});

	// Scrolls only the list. scrollIntoView would move the page under it too.
	function keepVisible(el: Element | null | undefined): void {
		if (!list || !el) return;
		const box = list.getBoundingClientRect();
		const rect = el.getBoundingClientRect();
		if (rect.top < box.top) list.scrollTop -= box.top - rect.top;
		else if (rect.bottom > box.bottom)
			list.scrollTop += rect.bottom - box.bottom;
	}

	$effect(() => {
		const id = current;
		if (searching) return;
		keepVisible(list?.querySelector(`[data-entry="${id}"]`));
	});

	function moveTo(index: number): void {
		highlighted = (index + results.length) % results.length;
		keepVisible(document.getElementById(`${RESULT_ID}-${highlighted}`));
	}

	function handleKeydown(e: KeyboardEvent): void {
		if (!searching) return;
		if (e.key === "Escape") {
			query = "";
			return;
		}
		if (results.length === 0) return;
		if (e.key === "ArrowDown") {
			e.preventDefault();
			moveTo(highlighted + 1);
		} else if (e.key === "ArrowUp") {
			e.preventDefault();
			moveTo(highlighted - 1);
		} else if (e.key === "Enter") {
			e.preventDefault();
			onPick(results[highlighted].target);
		}
	}

	// A plain click jumps without a history entry. One with a modifier keeps the
	// browser's own meaning, such as opening a new tab.
	function pick(e: MouseEvent, target: SectionTarget): void {
		if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
		e.preventDefault();
		onPick(target);
	}
</script>

<div class="flex min-h-0 flex-col gap-3.5 {className}">
	<!-- svelte-ignore a11y_no_static_element_interactions -->
	<div class="shrink-0" onkeydown={handleKeydown}>
		<SearchInput bind:value={query} variant="field" clearable />
	</div>

	<div bind:this={list} class="min-h-0 flex-1 overflow-y-auto">
		{#if searching}
			{#if results.length === 0}
				<p class="px-2.5 py-2 text-sm italic text-tan">No matches</p>
			{:else}
				{#each groups as group (group.kind)}
					<div
						class="px-2.5 pb-1 pt-2 text-[10px] font-bold uppercase tracking-wide text-tan opacity-70"
					>
						{group.kind}
					</div>
					{#each group.entries as entry (entry.key)}
						{@const index = results.indexOf(entry)}
						<button
							id="{RESULT_ID}-{index}"
							type="button"
							class="flex w-full flex-col items-start rounded-md px-2.5 py-1.5 text-left {index ===
							highlighted
								? 'bg-surface-raised'
								: ''}"
							onclick={() => onPick(entry.target)}
							onmouseenter={() => (highlighted = index)}
						>
							<span class="text-sm font-semibold text-bright"
								>{entry.label}</span
							>
							{#if entry.detail}
								<span class="text-xs text-tan opacity-70">{entry.detail}</span>
							{/if}
						</button>
					{/each}
				{/each}
			{/if}
		{:else}
			<nav class="flex flex-col gap-1.5" aria-label="Analysis">
				{#each sections as section (section.id)}
					{@const active = section.id === current}
					<div>
						<a
							href="#{section.id}"
							data-entry={section.id}
							aria-current={active ? "true" : undefined}
							class="flex min-h-[34px] items-center rounded-md px-2.5 text-sm font-bold transition-colors hover:bg-surface-hover {active
								? 'bg-surface-raised text-white'
								: 'text-bright'}"
							onclick={(e) =>
								pick(e, { tab: section.id, anchor: null, view: null })}
							>{section.label}</a
						>
						{#if section.headings.length > 0}
							<ul>
								{#each section.headings as heading (heading.key)}
									<li>
										<a
											href="#{section.id}"
											class="flex min-h-[30px] items-center rounded-md pl-[22px] pr-2.5 text-sm text-tan transition-colors hover:bg-surface-hover"
											onclick={(e) => pick(e, heading)}>{heading.title}</a
										>
									</li>
								{/each}
							</ul>
						{/if}
					</div>
				{/each}
			</nav>
		{/if}
	</div>
</div>
