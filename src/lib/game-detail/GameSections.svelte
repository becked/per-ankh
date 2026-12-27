<script lang="ts">
	// The analyst view's long page: every tab of the game as one section after
	// another, with the section list beside it. Below `lg` the list is in a
	// panel instead, opened by a sticky bar that names the section in view.
	//
	// Overview is rendered on the server. Each other section mounts, and fetches
	// its chunk, when it comes near the view or a jump goes to it.
	import { untrack } from "svelte";
	import type { cloudApi } from "$lib/api-cloud";
	import ChevronMark from "$lib/ui/ChevronMark.svelte";
	import Popover from "$lib/ui/Popover.svelte";
	import GameTab from "./GameTab.svelte";
	import SectionList from "./SectionList.svelte";
	import {
		GAME_TABS,
		gameTabLabel,
		getGameTabState,
		resolveTabId,
	} from "./game-tabs.svelte";
	import type { DetailPlayer } from "./helpers";
	import { SectionScroll, sectionLoaded } from "./section-scroll.svelte";
	import { gameSections, type SectionTarget } from "./tab-blocks";

	let {
		game,
		players,
	}: {
		game: Awaited<ReturnType<typeof cloudApi.getGame>>;
		players: DetailPlayer[];
	} = $props();

	const tabState = getGameTabState();
	const scroll = new SectionScroll();
	const sections = $derived(gameSections(game, players));

	let root = $state<HTMLElement | null>(null);
	let bar = $state<HTMLElement | null>(null);
	let listOpen = $state(false);

	$effect(() => {
		if (root && bar) return scroll.attach(root, bar);
	});

	function goTo(target: SectionTarget): void {
		if (target.view) Object.assign(tabState.views, target.view);
		scroll.jump(target.tab, target.anchor);
		listOpen = false;
	}

	// The hash isn't sent to the server, so the page renders from the top and
	// jumps to the linked section on mount.
	function jumpToHash(): void {
		const id = resolveTabId(window.location.hash.replace(/^#/, ""));
		const tab = GAME_TABS.find((t) => t.id === id);
		if (tab) scroll.jump(tab.id);
	}
	$effect(() => untrack(jumpToHash));

	// The hash follows the section in view, so a reload or a shared link opens
	// there. Through replaceState, so scrolling adds no history entries.
	$effect(() => {
		const hash = scroll.current === "overview" ? "" : `#${scroll.current}`;
		if (window.location.hash !== hash) {
			history.replaceState(
				history.state,
				"",
				`${window.location.pathname}${window.location.search}${hash}`,
			);
		}
	});
</script>

<svelte:window onhashchange={jumpToHash} />

<!-- GameSkeleton (src/routes/games/[id]/GameSkeleton.svelte) draws this layout
     while a navigation to a game's analysis view is pending. Update it when
     this layout changes. -->
<!-- --sticky-top drops a section's own sticky toolbar (STICKY_TOOLBAR_CLASS)
     below the bar. It is measured from the bar's height. -->
<div
	bind:this={root}
	class="[--sticky-top:3rem] lg:flex lg:items-start lg:gap-8 lg:[--sticky-top:0.25rem]"
>
	<!-- The negative top cancels the page's top padding, so nothing shows above
	     the bar while it is stuck. -->
	<div
		bind:this={bar}
		class="sticky -top-4 z-20 mb-4 bg-blue-gray py-2 lg:hidden"
	>
		<Popover
			bind:open={listOpen}
			align="start"
			ariaLabel="Analysis"
			contentClass="w-[min(92vw,24rem)]"
			frameClass="border-2 border-black bg-blue-gray p-3 shadow-lg"
		>
			{#snippet trigger({ props })}
				<button
					{...props}
					type="button"
					class="flex h-11 w-full items-center justify-between rounded-lg border border-black bg-surface-raised px-4 text-sm font-bold text-bright transition-colors hover:bg-surface-raised-hover"
				>
					{gameTabLabel(scroll.current)}
					<ChevronMark open={listOpen} />
				</button>
			{/snippet}
			<!-- 1.75rem is the panel's own padding and border. -->
			<SectionList
				{game}
				{players}
				{sections}
				current={scroll.current}
				onPick={goTo}
				class="h-[min(60vh,calc(var(--bits-popover-content-available-height)-1.75rem))]"
			/>
		</Popover>
	</div>

	<!-- Until the scroller is measured, the height allows for the header and the
	     page's padding. -->
	<aside
		class="sticky top-0 hidden w-[230px] shrink-0 lg:flex"
		style:height={scroll.viewHeight === null
			? "calc(100dvh - 7rem)"
			: `${scroll.viewHeight - 32}px`}
	>
		<SectionList
			{game}
			{players}
			{sections}
			current={scroll.current}
			onPick={goTo}
			class="w-full"
		/>
	</aside>

	<div class="flex min-w-0 flex-col gap-9 lg:flex-1">
		{#each GAME_TABS as tab (tab.id)}
			{@const mounted = scroll.reached.has(tab.id)}
			<!-- A size container, so a tab's grid adds columns from the width it
			     actually has (`@wide:`). A section holds a height until its
			     component arrives, so the page below it isn't all in view at
			     once. -->
			<section
				data-section={tab.id}
				aria-labelledby="section-{tab.id}"
				class="@container {mounted && sectionLoaded(tab.id)
					? ''
					: 'min-h-[400px]'}"
			>
				<h2
					id="section-{tab.id}"
					class="mb-3 text-[22px] font-bold leading-tight text-white"
				>
					{tab.label}
				</h2>
				{#if mounted}
					<GameTab {game} tab={tab.id} />
				{/if}
			</section>
		{/each}
	</div>
</div>
