<script lang="ts">
	// A game's analysis view: the summary row, then the tabs, led by the
	// Find row.
	//
	// On a phone (#454) the tab bar gives way to a recap and a list: the
	// summary row, the momentum chart of a two-human game with its written
	// summary, then the Find row and one row per tab. A tab's row opens it full
	// screen, as a shallow-routed history entry, so the browser's Back closes it.
	import { untrack } from "svelte";
	import { Dialog, Tabs } from "bits-ui";
	import { pushState, replaceState } from "$app/navigation";
	import { page } from "$app/state";
	import type { cloudApi } from "$lib/api-cloud";
	import Select from "$lib/ui/Select.svelte";
	import { scrollParent } from "$lib/utils/scroll-parent";
	import { phoneLayout } from "$lib/ui/phone-layout.svelte";
	import { formatEnum, nationName } from "$lib/utils/formatting";
	import { mapScriptLabel } from "$lib/map-settings";
	import { winningSeats } from "$lib/winning-team";
	import SpriteIcon from "./SpriteIcon.svelte";
	import FindButton from "./FindButton.svelte";
	import GameFind from "./GameFind.svelte";
	import GameMomentum from "./GameMomentum.svelte";
	import GameTab from "./GameTab.svelte";
	import { gameSeatIds, resolveGamePlayers } from "./helpers";
	import {
		GAME_TABS,
		GameTabState,
		resolveTabId,
		setGameTabState,
		type FindTarget,
		type GamePlace,
		type GameTabId,
		type TabOpening,
	} from "./game-tabs.svelte";
	import {
		SAFE_AREA_PADDING_CLASS,
		SUNKEN_TRAY_CLASS,
		TAB_CHIP_CLASS,
		TAB_TRIGGER_CLASS,
	} from "$lib/ui/classes";

	let { game }: { game: Awaited<ReturnType<typeof cloudApi.getGame>> } =
		$props();

	const gameDetails = $derived(game.game_details);

	// ─── Persistent UI state ──────────────────────────────────────────
	const tabState = setGameTabState(new GameTabState(() => game));

	let activeTab = $state<string>("overview");

	// Overview is the page's own URL, with no hash.
	const tabHash = (id: string): string => (id === "overview" ? "" : `#${id}`);

	const phone = $derived(phoneLayout.current);

	// Deep-link the active tab via the URL hash (#military), so a reload or a
	// shared link restores the tab instead of falling back to Overview. The
	// hash isn't sent to the server, so SSR renders Overview and the client
	// switches on mount (one frame); a clean, non-history-polluting replaceState
	// keeps the URL in sync as the user changes tabs. On a phone a hash opens
	// its tab full screen (`linkedTab` below).
	$effect(() => {
		const fromHash = window.location.hash.replace(/^#/, "");
		if (fromHash) {
			untrack(() => {
				activeTab = resolveTabId(fromHash);
				linkedTab = activeTab;
			});
		}
	});
	$effect(() => {
		// The phone's open tab owns the hash through its history entries.
		if (phone) return;
		const target = tabHash(activeTab);
		if (window.location.hash !== target) {
			history.replaceState(
				history.state,
				"",
				`${window.location.pathname}${window.location.search}${target}`,
			);
		}
	});

	// ─── The phone's full-screen tab ──────────────────────────────────
	// The tab a phone has open, or null for the recap and its list. One the
	// list opened rides on its history entry (page.state); one a shared link
	// opened has no entry of its own, so it is held here until closed.
	let linkedTab = $state<string | null>(null);
	const pushedTab = $derived(
		(page.state as { gameTab?: string }).gameTab ?? null,
	);
	const openTabId = $derived(phone ? (pushedTab ?? linkedTab) : null);
	const openTab = $derived(GAME_TABS.find((t) => t.id === openTabId) ?? null);

	function openPhoneTab(id: GameTabId): void {
		opening = null;
		activeTab = id;
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- the page's own path, already resolved; only the hash changes
		pushState(`${page.url.pathname}${page.url.search}#${id}`, {
			gameTab: id,
		});
	}

	function closePhoneTab(): void {
		if (pushedTab !== null) {
			history.back();
			return;
		}
		linkedTab = null;
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- the page's own path, already resolved; only the hash is dropped
		replaceState(`${page.url.pathname}${page.url.search}`, {});
	}

	// A row of the phone's list, the Find row included.
	const PHONE_ROW_CLASS =
		"flex w-full items-center gap-3 px-4 py-3 text-left text-sm font-bold text-tan transition-colors hover:bg-surface-hover";

	// The Find button above the tabs and in the pinned bar.
	// Its hover is deliberately darker than the tabs' bright one. Don't match them.
	const FIND_CHIP_CLASS = `flex items-center gap-2 bg-surface text-left transition-colors hover:bg-surface-hover ${TAB_CHIP_CLASS}`;

	// ─── Find in this game ────────────────────────────────────────────
	// Where the open tab scrolls to: a Find result, the place Back returns to, or
	// the tab's top from the pinned bar. A tab opened any other way clears it, so
	// coming back to the tab doesn't scroll again.
	let opening = $state.raw<TabOpening | null>(null);

	let finding = $state(false);

	function openResult({ tab, anchor, view }: FindTarget): void {
		const target: TabOpening = { anchor, focus: true };
		if (phone) {
			Object.assign(tabState.views, view);
			openPhoneTab(tab);
			opening = target;
			return;
		}
		// The entry the reader leaves keeps their place, and the result gets an
		// entry of its own. The effect below goes to whichever is current.
		const { pathname, search, hash } = window.location;
		const here: GamePlace = {
			tab: activeTab as GameTabId,
			views: $state.snapshot(tabState.views),
			opening: {
				anchor: null,
				focus: false,
				scrollTop: tray ? (scrollParent(tray)?.scrollTop ?? 0) : 0,
			},
		};
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- the page's own URL, unchanged
		replaceState(`${pathname}${search}${hash}`, {
			...page.state,
			gamePlace: here,
		});
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- the page's own path, already resolved; only the hash changes
		pushState(`${pathname}${search}${tabHash(tab)}`, {
			gamePlace: { tab, views: { ...view }, opening: target },
		});
	}

	// Runs for a picked result, and for Back and Forward between results. The
	// hash follows the tabs without touching the entry's state, so a place whose
	// tab is no longer the hash's is out of date, and the hash wins.
	$effect(() => {
		const place = (page.state as { gamePlace?: GamePlace }).gamePlace;
		if (!place) return;
		untrack(() => {
			if (phone) return;
			const tab =
				resolveTabId(window.location.hash.replace(/^#/, "")) || "overview";
			activeTab = tab;
			opening = null;
			if (place.tab !== tab) return;
			Object.assign(tabState.views, place.views);
			opening = { ...place.opening };
		});
	});

	// ─── The pinned bar ───────────────────────────────────────────────
	// Stands in for the tabs once they scroll away: the open tab, as a menu of
	// all of them, and the Find button. Its height is also `--pinned-bar`, which
	// keeps what a jump scrolls to, and a tab's sticky toolbar, below it.
	const PINNED_BAR_HEIGHT = 44;
	let tray = $state<HTMLElement | null>(null);
	let trayGone = $state(false);

	$effect(() => {
		if (!tray) return;
		const observer = new IntersectionObserver(
			(entries) => {
				const entry = entries[entries.length - 1];
				// Gone past the top, not still below the bottom of a short window.
				trayGone =
					!entry.isIntersecting &&
					entry.rootBounds !== null &&
					entry.boundingClientRect.top < entry.rootBounds.top;
			},
			{
				root: scrollParent(tray),
				// A few pixels more than the bar, so the bar covers what is left of
				// the tabs when a jump lands at the top of a tab.
				rootMargin: `-${PINNED_BAR_HEIGHT + 4}px 0px 0px 0px`,
			},
		);
		observer.observe(tray);
		return () => observer.disconnect();
	});

	const tabOptions = GAME_TABS.map(({ id, label }) => ({ value: id, label }));

	function openFromBar(id: string | null): void {
		if (id === null) return;
		activeTab = id;
		opening = { anchor: null, focus: false };
	}

	// The recap's momentum chart leads with the seat the tabs lead with.
	const players = $derived(resolveGamePlayers(game));
	const leadPlayerId = $derived(gameSeatIds(game, players).leadPlayerId);

	// ─── Derived display values ───────────────────────────────────────
	// Source of truth is the games row's user_nation, which the cloud Worker
	// fills in via COALESCE(g.user_nation, first-human-player.nation) — see
	// cloud/src/games.ts listGames / getGame / public-recent. Falls through to
	// the alphabetical-first-human heuristic when absent.
	const humanNation = $derived(
		game.user_nation ??
			gameDetails.players.find((p) => p.is_human)?.nation ??
			null,
	);

	// Uploader's Discord display_name + their user_won flag, both from the
	// games row + users JOIN. Together they let the winner card show the
	// user's identity ("becked") when the save's leader-name field is empty —
	// Old World writes "" for solo games whose player never set a custom
	// leader name. Both are null for observer-mode uploads.
	const userDisplayName = $derived(game.user_display_name ?? null);
	const userWon = $derived(game.user_won ?? null);

	// The Winner card's text. A win is per team in Old World, so a team game
	// names every seat on the winning team — "Ezana (Aksum) + Hammurabi
	// (Babylonia)" — rather than the one seat the blob resolved it to (#384).
	// The single-seat wording below is unchanged; `games.winner_name` /
	// `winner_nation` stay single-valued and keep naming that seat.
	const winnerLabel = $derived.by(() => {
		const seats = winningSeats(game.match_metadata.winner, game.player_roster);
		if (seats.size > 1) {
			const label = [...seats]
				.map((id) => {
					const p = gameDetails.players.find((x) => x.player_id === id);
					const nation = p?.nation ? nationName(p.nation) : null;
					// The uploader's own seat falls back to their account name
					// when the save wrote no leader name, as the single-seat
					// form below and OverviewTab's nation cards do.
					const name =
						p?.player_name ||
						(id === game.uploader_player_index ? userDisplayName : null);
					if (name && nation) return `${name} (${nation})`;
					return nation ?? name ?? null;
				})
				.filter((part) => part !== null)
				.join(" + ");
			if (label) return label;
		}
		if (!gameDetails.winner_civilization) return "-";
		const nation = nationName(gameDetails.winner_civilization);
		// Prefer the save's in-game leader name. Only when it's empty (Old
		// World writes "" for solo saves whose player never set a custom name)
		// do we fall back to the uploader's account name, and only if they won.
		if (gameDetails.winner_name)
			return `${gameDetails.winner_name} (${nation})`;
		if (userWon && userDisplayName) return `${userDisplayName} (${nation})`;
		return nation;
	});
</script>

<!-- GameSkeleton (src/routes/games/[id]/GameSkeleton.svelte) draws the summary
     row, the tab bar with its Find row and the tab pane's height while a
     navigation to a game's analysis view is pending. Update it when their
     layout changes. -->

<GameFind {game} {players} bind:open={finding} onPick={openResult} />

<!-- Summary Section -->
<div
	class="mb-6 rounded-lg p-4"
	style="background-color: rgb(var(--color-surface));"
>
	<div class="grid grid-cols-2 gap-3 lg:grid-cols-5">
		<!-- Player -->
		<div
			class="rounded-lg p-3"
			style="background-color: rgb(var(--color-surface-raised));"
		>
			<p class="mb-1 flex items-center gap-1 text-xs font-bold text-gray-400">
				{#if humanNation}
					<SpriteIcon
						category="crests"
						value={humanNation}
						size={14}
						alt={nationName(humanNation)}
					/>
				{/if}
				Player
			</p>
			<p class="text-lg font-bold" style="color: rgb(var(--color-bright));">
				{nationName(humanNation)}
			</p>
		</div>

		<!-- Winner -->
		<div
			class="rounded-lg p-3"
			style="background-color: rgb(var(--color-surface-raised));"
		>
			<p class="mb-1 flex items-center gap-1 text-xs font-bold text-gray-400">
				<SpriteIcon
					category="icons"
					value="ACHIEVEMENT_WIN"
					size={14}
					alt="Winner"
				/>
				Winner
			</p>
			<p class="text-lg font-bold" style="color: rgb(var(--color-bright));">
				{winnerLabel}
			</p>
		</div>

		<!-- Victory Type -->
		<div
			class="rounded-lg p-3"
			style="background-color: rgb(var(--color-surface-raised));"
		>
			<p class="mb-1 flex items-center gap-1 text-xs font-bold text-gray-400">
				<SpriteIcon
					category="icons"
					value="VICTORY_NORMAL"
					size={14}
					alt="Victory Type"
				/>
				Victory Type
			</p>
			<p class="text-lg font-bold" style="color: rgb(var(--color-bright));">
				{#if gameDetails.winner_victory_type}
					{formatEnum(gameDetails.winner_victory_type, "VICTORY_")}
				{:else}
					-
				{/if}
			</p>
		</div>

		<!-- Map -->
		{#if gameDetails.map_class}
			<div
				class="rounded-lg p-3"
				style="background-color: rgb(var(--color-surface-raised));"
			>
				<p class="mb-1 flex items-center gap-1 text-xs font-bold text-gray-400">
					<SpriteIcon
						category="icons"
						value="MAP_OVERVIEW"
						size={14}
						alt="Map"
					/>
					Map
				</p>
				<p class="text-lg font-bold" style="color: rgb(var(--color-bright));">
					{mapScriptLabel(gameDetails.map_class)}
				</p>
			</div>
		{/if}

		<!-- Turns -->
		<div
			class="rounded-lg p-3"
			style="background-color: rgb(var(--color-surface-raised));"
		>
			<p class="mb-1 flex items-center gap-1 text-xs font-bold text-gray-400">
				<SpriteIcon category="icons" value="TURN" size={14} alt="Turns" />
				Turns
			</p>
			<p class="text-lg font-bold" style="color: rgb(var(--color-bright));">
				{gameDetails.total_turns}
			</p>
		</div>
	</div>
</div>

{#if phone}
	<GameMomentum
		{players}
		{leadPlayerId}
		totalTurns={gameDetails.total_turns}
		playerHistory={game.player_history}
		allYields={game.yield_history}
		cities={game.city_statistics.cities}
		tileOwnershipHistory={game.tile_ownership_history}
		eventLogs={game.event_logs}
		momentumSummary={game.momentum_summary ?? null}
		momentumSummaryPending={game.momentum_summary_pending ?? false}
	/>

	<nav
		class="divide-y divide-black overflow-hidden rounded-lg bg-surface"
		aria-label="Analysis"
	>
		<FindButton onclick={() => (finding = true)} class={PHONE_ROW_CLASS} />
		{#each GAME_TABS as tab (tab.id)}
			<button
				type="button"
				class={PHONE_ROW_CLASS}
				onclick={() => openPhoneTab(tab.id)}
			>
				<span class="flex w-5 flex-none justify-center">
					<SpriteIcon
						category={tab.icon.category}
						value={tab.icon.value}
						size={20}
						alt=""
					/>
				</span>
				<span class="flex-1">{tab.label}</span>
				<span class="text-tan opacity-60" aria-hidden="true">›</span>
			</button>
		{/each}
	</nav>

	<Dialog.Root
		open={openTab !== null}
		onOpenChange={(o) => {
			if (!o) closePhoneTab();
		}}
	>
		<Dialog.Portal>
			<Dialog.Content
				class="fixed inset-0 z-40 flex flex-col bg-blue-gray {SAFE_AREA_PADDING_CLASS}"
			>
				{#if openTab}
					<header
						class="flex shrink-0 items-center gap-2 border-b-[3px] border-black px-2 py-2"
					>
						<button
							type="button"
							class="flex items-center gap-1 rounded px-2 py-1 text-sm font-bold text-tan transition-colors hover:text-orange"
							onclick={closePhoneTab}
						>
							<span aria-hidden="true">‹</span>
							Back
						</button>
						<Dialog.Title class="truncate text-lg font-bold text-tan">
							{openTab.label}
						</Dialog.Title>
					</header>
					<div class="tab-pane min-h-0 flex-1 overflow-y-auto p-4 @container">
						<GameTab {game} tab={openTab.id} openAt={opening} />
					</div>
				{/if}
			</Dialog.Content>
		</Dialog.Portal>
	</Dialog.Root>
{:else}
	<!-- Tabs -->
	<Tabs.Root
		bind:value={activeTab}
		onValueChange={() => (opening = null)}
		style="--pinned-bar: {PINNED_BAR_HEIGHT}px"
	>
		<!-- No height of its own, so the bar covers the page and never moves it.
		     Ahead of the tabs, so it is stuck by the time they are gone.
		     -top-4 cancels the page's pt-4, which sticky offsets start from. -->
		<div class="sticky -top-4 z-20 h-0">
			{#if trayGone}
				<div
					class="flex items-center gap-2 rounded-b-lg border border-t-0 border-surface bg-surface-sunken px-2 shadow-lg"
					style="height: {PINNED_BAR_HEIGHT}px"
				>
					<Select
						value={activeTab}
						onChange={openFromBar}
						options={tabOptions}
						ariaLabel="Analysis tab"
						class="h-8 font-bold"
						borderless
					/>
					<FindButton
						onclick={() => (finding = true)}
						class="flex-1 {FIND_CHIP_CLASS}"
					/>
				</div>
			{/if}
		</div>

		<!-- Tab Navigation -->
		<div bind:this={tray} class="{SUNKEN_TRAY_CLASS} mx-auto">
			<!-- One column in the tray, so the Find row is as wide as the tabs. -->
			<div class="flex flex-col gap-1">
				<FindButton onclick={() => (finding = true)} class={FIND_CHIP_CLASS} />
				<Tabs.List class="flex flex-wrap gap-1">
					{#each GAME_TABS as tab (tab.id)}
						<Tabs.Trigger value={tab.id} class={TAB_TRIGGER_CLASS}
							>{tab.label}</Tabs.Trigger
						>
					{/each}
				</Tabs.List>
			</div>
		</div>

		{#each GAME_TABS as tab (tab.id)}
			<!-- A size container, so a tab's grid adds columns from the width it
		     actually has (`@wide:`): only the full track of a wide display
		     gives it that much. -->
			<Tabs.Content value={tab.id} class="tab-pane min-h-[400px] @container">
				<GameTab
					{game}
					tab={tab.id}
					openAt={tab.id === activeTab ? opening : null}
				/>
			</Tabs.Content>
		{/each}
	</Tabs.Root>
{/if}

<style>
	/* Custom fade-in animation for tab switching */
	:global(.tab-pane) {
		animation: fadeIn 0.3s;
	}

	@keyframes fadeIn {
		from {
			opacity: 0;
		}
		to {
			opacity: 1;
		}
	}
</style>
