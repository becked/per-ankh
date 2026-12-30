<script lang="ts">
	// One tab of a game's analysis, rendered from the whole game by the tab's
	// id (game-tabs holds the list). Every view of a game that shows tabs
	// renders them through it, such as the map view's lightboxes, so a tab
	// needs nothing its host computes. What the tabs bind (chart selections,
	// switch positions, table sorts) belongs to the host, which provides it via
	// context (see GameTabState), so it outlives the tab.
	import type { cloudApi } from "$lib/api-cloud";
	import ChunkFallback from "$lib/ui/ChunkFallback.svelte";
	import { scrollParent } from "$lib/utils/scroll-parent";
	import { gameSeatIds, resolveGamePlayers } from "./helpers";
	import { hasVictoryPoints, victoryPointsByPlayer } from "./victory-points";
	import { winningSeats } from "$lib/winning-team";
	import { turnPositions } from "$lib/turn-order";
	import {
		getGameTabState,
		type GameTabId,
		type TabOpening,
	} from "./game-tabs.svelte";
	import { LAZY_TABS, lazyTab } from "./tab-components.svelte";
	import OverviewTab from "./OverviewTab.svelte";
	// eslint-disable-next-line no-unused-vars -- TimelineTab pending redesign, see commented block below
	import TimelineTab from "./TimelineTab.svelte";

	let {
		game,
		tab,
		openAt = null,
	}: {
		game: Awaited<ReturnType<typeof cloudApi.getGame>>;
		tab: GameTabId;
		// Where in the tab to scroll to, for a host that opened it for one chart,
		// such as the map view's yield strip or a Find result. Null for a tab
		// opened by name, which stays where it is.
		openAt?: TabOpening | null;
	} = $props();

	const tabState = getGameTabState();

	// The rest of the tabs arrive as their own chunks (tab-components), so each
	// is undefined until the one being rendered has loaded — the `&&` in every
	// branch below. Reading them one tab at a time, rather than through a single
	// shared component type, is what keeps each branch's props type-checked.
	const EventsTab = $derived(LAZY_TABS.events.value);
	const LawsTab = $derived(LAZY_TABS.laws.value);
	const TechsTab = $derived(LAZY_TABS.techs.value);
	const OrdersTab = $derived(LAZY_TABS.orders.value);
	const YieldsTab = $derived(LAZY_TABS.economics.value);
	const MilitaryTab = $derived(LAZY_TABS.military.value);
	const CitiesTab = $derived(LAZY_TABS.cities.value);
	const EconomyTab = $derived(LAZY_TABS.economy.value);
	const WondersTab = $derived(LAZY_TABS.wonders.value);
	const FamiliesTab = $derived(LAZY_TABS.families.value);
	const ReligionTab = $derived(LAZY_TABS.religion.value);
	const SpecialistsTab = $derived(LAZY_TABS.specialists.value);
	const SettingsTab = $derived(LAZY_TABS.settings.value);

	// Fetch the open tab's chunk. In an effect rather than at render so SSR,
	// which only ever renders Overview, starts no download of its own.
	const slot = $derived(lazyTab(tab));
	$effect(() => {
		slot?.start();
	});

	// ─── Opening at a place ───────────────────────────────────────────
	// Waits for the tab's chunk, then for the next frame: the map view renders
	// this inside a <dialog> that is display:none until showModal()
	// (FullscreenDialog), and an element with no layout box can't be scrolled
	// to. The frame callback runs after the dialog has opened whichever order
	// the two effects take.
	let root = $state<HTMLElement | null>(null);
	const loaded = $derived(slot === undefined || slot.value !== undefined);

	$effect(() => {
		const opening = openAt;
		const el = root;
		if (!loaded || !opening || !el) return;
		const frame = requestAnimationFrame(() => showPlace(el, opening));
		return () => cancelAnimationFrame(frame);
	});

	// A place the tab isn't showing, such as one its own filter hides, falls
	// back to the top of the tab.
	function showPlace(
		el: HTMLElement,
		{ anchor, focus, scrollTop }: TabOpening,
	): void {
		if (scrollTop !== undefined) {
			scrollParent(el)?.scrollTo({ top: scrollTop });
			return;
		}
		const block =
			anchor === null
				? null
				: el.querySelector<HTMLElement>(`[data-block="${anchor}"]`);
		const place = block ?? el;
		place.scrollIntoView({ block: "start" });
		if (!focus) return;
		place.tabIndex = -1;
		place.focus({ preventScroll: true });
	}

	// Fields the Worker's blob schema doesn't require (cloud/src/schemas/game.ts).
	// A blob parsed before a field existed doesn't carry it, so each defaults to
	// [] and the tabs it feeds hide or trim what it would have shown.
	const units = $derived(game.units ?? []);
	const techChoices = $derived(game.tech_choices ?? []);
	const characters = $derived(game.characters ?? []);
	const characterTraits = $derived(game.character_traits ?? []);
	const playerGoals = $derived(game.player_goals ?? []);
	const families = $derived(game.families ?? []);
	const memoryData = $derived(game.memory_data ?? []);
	const storyEvents = $derived(game.story_events ?? []);
	const yieldPrices = $derived(game.yield_price_history ?? []);
	const playerResources = $derived(game.player_resources ?? []);
	const familyOpinionHistory = $derived(game.family_opinion_history ?? []);
	const religionOpinionHistory = $derived(game.religion_opinion_history ?? []);
	const projectsProduced = $derived(game.projects_produced ?? []);
	const mercenaryEvents = $derived(game.mercenary_events ?? []);

	// The uploader's Discord display name, from the games row. Null for
	// observer-mode uploads.
	const userDisplayName = $derived(game.user_display_name ?? null);

	// Per-player iteration source: roster players enriched with a stable
	// playerId + unique label + color. Mirror-match safe (nation alone isn't).
	const resolvedPlayers = $derived(resolveGamePlayers(game));

	// The uploader's seat and the seat every per-player surface leads with,
	// resolved once here rather than per tab so all of them agree.
	const seats = $derived(gameSeatIds(game, resolvedPlayers));
	const uploaderPlayerId = $derived(seats.uploaderPlayerId);
	const leadId = $derived(seats.leadPlayerId);

	// Every seat on the winning team. Old World decides a win per team
	// (`Game.isWinnerTeam`), and the blob resolves it to the lowest seat on
	// that team, so the Nations cards would badge one of a 2v2's two winners
	// (#384). Here rather than in the tab because the roster the team ids live
	// on is the blob's, which only this component holds.
	const winningPlayerIds = $derived(
		winningSeats(game.match_metadata.winner, game.player_roster),
	);

	// The Settings tab's players in the order they move, by the rule the stats'
	// Turn order tab stores (src/lib/turn-order.ts). Here rather than in the
	// tab for the reason above: the roster's team ids are on the blob. Seats
	// that move at once share a position and keep slot order among themselves,
	// and a seat with no position sorts after those with one, so a game the
	// rule gives no positions — the Simultaneous turn style, or a blob that
	// cannot say — lists every seat in slot order.
	const turnOrderedPlayers = $derived.by(() => {
		const positions = turnPositions(
			game.player_roster,
			game.game_details.setup_parameters?.TurnStyle ?? null,
		);
		const position = (playerId: number): number =>
			positions.get(playerId)?.position ?? Infinity;
		return [...resolvedPlayers].sort((a, b) => {
			const pa = position(a.playerId);
			const pb = position(b.playerId);
			return pa === pb ? a.playerId - b.playerId : pa - pb;
		});
	});

	const victoryPointsEnabled = $derived(
		hasVictoryPoints(game.game_details.victory_conditions),
	);

	// Every seat's victory points as the game's victory screen computes them,
	// recomputed over the save's end state because the recorded series samples
	// at each seat's turn start (victory-points.ts). Null where this blob
	// cannot answer. Here rather than in either tab because both show it —
	// the Overview tab's metric bar and the Events tab's chart — and a seat's
	// bar and line cannot disagree if they read one map. `$derived` is lazy,
	// so a tab that takes neither prop never computes it.
	const victoryPoints = $derived(
		victoryPointsByPlayer({
			parserVersion: game.parser_version,
			victoryConditions: game.game_details.victory_conditions,
			enabledMods: game.game_details.enabled_mods,
			playerHistory: game.player_history,
			cities: game.city_statistics.cities,
			mapTiles: game.map_tiles,
			completedTechs: game.completed_techs,
		}),
	);
</script>

<div
	bind:this={root}
	class="scroll-mt-[calc(1rem+var(--pinned-bar,0px))] outline-none"
>
	{#if tab === "overview"}
		<OverviewTab
			{winningPlayerIds}
			gameDetails={game.game_details}
			eventLogs={game.event_logs}
			momentumSummary={game.momentum_summary ?? null}
			momentumSummaryPending={game.momentum_summary_pending ?? false}
			players={resolvedPlayers}
			playerHistory={game.player_history}
			allYields={game.yield_history}
			completedTechs={game.completed_techs}
			currentLaws={game.current_laws}
			unitsProduced={game.units_produced}
			cityStatistics={game.city_statistics}
			tileOwnershipHistory={game.tile_ownership_history}
			{victoryPoints}
			{victoryPointsEnabled}
			improvementData={game.improvement_data}
			gameReligions={game.game_religions}
			playerWonders={game.player_wonders}
			leadPlayerId={leadId}
			{uploaderPlayerId}
			{userDisplayName}
		/>

		<!-- Timeline tab hidden pending redesign
{:else if tab === "timeline"}
	<TimelineTab
		gameDetails={game.game_details}
		players={resolvedPlayers}
		techDiscoveryHistory={game.tech_discovery_history}
		lawAdoptionHistory={game.law_adoption_history}
		cityStatistics={game.city_statistics}
		eventLogs={game.event_logs}
		playerHistory={game.player_history}
		allYields={game.yield_history}
		playerWonders={game.player_wonders}
		gameReligions={game.game_religions}
		bind:categoryFilters={tabState.timelineFilters}
	/>
	-->
	{:else if tab === "events" && EventsTab}
		<EventsTab
			{game}
			eventLogs={game.event_logs}
			playerHistory={game.player_history}
			players={resolvedPlayers}
			{victoryPoints}
			bind:listView={tabState.views.events}
			bind:chartFilter={tabState.chartFilters.points}
			bind:tableState={tabState.tables.events}
			bind:pinsTableState={tabState.tables.pins}
		/>
	{:else if tab === "laws" && LawsTab}
		<LawsTab
			{game}
			players={resolvedPlayers}
			lawAdoptionHistory={game.law_adoption_history}
			bind:chartFilter={tabState.chartFilters.laws}
			bind:tableState={tabState.tables.laws}
		/>
	{:else if tab === "techs" && TechsTab}
		<!-- The final turn's tiles, always: the science breakdown decomposes the
	     end state (#269). -->
		<TechsTab
			{game}
			players={resolvedPlayers}
			techDiscoveryHistory={game.tech_discovery_history}
			completedTechs={game.completed_techs}
			allYields={game.yield_history}
			lawAdoptionHistory={game.law_adoption_history}
			currentLaws={game.current_laws}
			improvementData={game.improvement_data}
			cityStatistics={game.city_statistics}
			{techChoices}
			mapTiles={game.map_tiles}
			{families}
			{memoryData}
			{storyEvents}
			{characters}
			{characterTraits}
			gameReligions={game.game_religions}
			gameOptions={game.game_details.game_options}
			leadPlayerId={leadId}
			bind:chartFilter={tabState.chartFilters.techs}
			bind:chartMode={tabState.views.techs}
		/>
	{:else if tab === "orders" && OrdersTab}
		<OrdersTab
			{game}
			players={resolvedPlayers}
			allYields={game.yield_history}
			playerHistory={game.player_history}
			{characters}
			{characterTraits}
			currentLaws={game.current_laws}
			{playerGoals}
			{storyEvents}
			bind:ordersChartFilter={tabState.chartFilters.orders}
			bind:legitimacyChartFilter={tabState.chartFilters.legitimacy}
		/>
	{:else if tab === "economics" && YieldsTab}
		<YieldsTab
			{game}
			players={resolvedPlayers}
			allYields={game.yield_history}
			bind:chartFilters={tabState.chartFilters}
		/>
	{:else if tab === "military" && MilitaryTab}
		<MilitaryTab
			{game}
			players={resolvedPlayers}
			playerHistory={game.player_history}
			unitsProduced={game.units_produced}
			{units}
			{characters}
			lawAdoptionHistory={game.law_adoption_history}
			techDiscoveryHistory={game.tech_discovery_history}
			{mercenaryEvents}
			leadPlayerId={leadId}
			bind:chartFilter={tabState.chartFilters.military}
			bind:tableState={tabState.tables.units}
		/>
	{:else if tab === "cities" && CitiesTab}
		<CitiesTab
			cityStatistics={game.city_statistics}
			playerNations={game.player_nations}
			bind:tableState={tabState.tables.cities}
			bind:cityVisibleColumns={tabState.cityVisibleColumns}
		/>
	{:else if tab === "economy" && EconomyTab}
		<EconomyTab
			{game}
			players={resolvedPlayers}
			improvementData={game.improvement_data}
			allYields={game.yield_history}
			{yieldPrices}
			eventLogs={game.event_logs}
			{playerResources}
			{projectsProduced}
			cityStatistics={game.city_statistics}
			playerWonders={game.player_wonders}
			unitsProduced={game.units_produced}
			{units}
			tileOwnershipHistory={game.tile_ownership_history}
			totalTurns={game.game_details.total_turns}
			leadPlayerId={leadId}
			bind:tableState={tabState.tables.improvements}
			bind:empireMode={tabState.views.economy}
		/>
	{:else if tab === "wonders" && WondersTab}
		<WondersTab
			players={resolvedPlayers}
			playerWonders={game.player_wonders}
			disabledImprovements={game.game_details.disabled_improvements}
			enabledDlc={game.game_details.enabled_dlc}
		/>
	{:else if tab === "families" && FamiliesTab}
		<FamiliesTab
			{game}
			players={resolvedPlayers}
			improvementData={game.improvement_data}
			cityStatistics={game.city_statistics}
			{families}
			{familyOpinionHistory}
			{units}
			{characters}
			{characterTraits}
			{playerGoals}
			playerHistory={game.player_history}
			totalTurns={game.game_details.total_turns}
			leadPlayerId={leadId}
			bind:legitimacyChartFilter={tabState.chartFilters.legitimacy}
		/>
	{:else if tab === "religion" && ReligionTab}
		<ReligionTab
			players={resolvedPlayers}
			gameReligions={game.game_religions}
			cityStatistics={game.city_statistics}
			{characters}
			{families}
			{religionOpinionHistory}
			totalTurns={game.game_details.total_turns}
			leadPlayerId={leadId}
		/>
	{:else if tab === "specialists" && SpecialistsTab}
		<SpecialistsTab
			{game}
			players={resolvedPlayers}
			improvementData={game.improvement_data}
			leadPlayerId={leadId}
			bind:tableState={tabState.tables.specialists}
		/>
	{:else if tab === "settings" && SettingsTab}
		<SettingsTab
			{game}
			gameDetails={game.game_details}
			players={turnOrderedPlayers}
			{characters}
			gameVersion={game.match_metadata.game_version}
		/>
	{:else}
		<!-- A real tab whose chunk hasn't arrived. `tab` is a GameTabId, so the
	     only way here is a fetch still in flight or a failed one. The analyst
	     view's pane is already floored at 400px (GameDetailView) and the map
	     view's lightbox fills its dialog, so nothing here moves what follows. -->
		<div class="flex min-h-[200px] items-center justify-center">
			<ChunkFallback
				failed={slot?.failed ?? false}
				message="This tab didn't load."
			/>
		</div>
	{/if}
</div>
