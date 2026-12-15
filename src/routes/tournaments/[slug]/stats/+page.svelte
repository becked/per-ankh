<script lang="ts">
	// Tournament stats page. Eleven tabs — Matches (the sortable match list,
	// each row linking to its uploaded game), Players (standings + nation
	// picks), Nations (nation win rate), Leaders (starting archetype and
	// traits), Wonders (build timing and builder win rate), Families (capital
	// family + per-nation picks), Families fielded (keep rate against the
	// pool's chance level), Yields (per-turn curves), Game length (turn-count
	// distribution), Records (the biggest numbers on each yield) and Casters
	// (casts by date + caster leaderboard) — spanning both stats
	// subsystems: Plane A tournament-native (standings + casters) and Plane B1
	// (the ChartBundle pointed at the tournament's games). Renders the charts
	// directly (no chart registry) through the shared ChartContainer, reusing the
	// chart theme/grid; the tab bar mirrors the user-stats chip tabs.
	import { Tabs } from "bits-ui";
	import { goto } from "$app/navigation";
	import { page } from "$app/state";
	import { cloudApi } from "$lib/api-cloud";
	import ChartContainer from "$lib/ChartContainer.svelte";
	import MatchTable from "$lib/tournament/MatchTable.svelte";
	import {
		filterMatchRows,
		matchStatusGroup,
		pickColumns,
		sortMatchRows,
		toMatchRows,
		toggleMatchSort,
		type MatchStatusGroup,
		type MatchTableState,
	} from "$lib/tournament/matches-table";
	import { MATCH_STATUS_LABEL } from "$lib/tournament/parts";
	import { buildSlotMaps } from "$lib/tournament/slot-identity";
	import { getZoneClock } from "$lib/tournament/zone-context.svelte";
	import Checkbox from "$lib/ui/Checkbox.svelte";
	import SegmentedSwitch from "$lib/ui/SegmentedSwitch.svelte";
	import LeaderArchetypesPanel from "$lib/stats/LeaderArchetypesPanel.svelte";
	import FamilyKeepsPanel from "$lib/stats/FamilyKeepsPanel.svelte";
	import FamilyStatsPanel from "$lib/stats/FamilyStatsPanel.svelte";
	import GameLengthPanel from "$lib/stats/GameLengthPanel.svelte";
	import TurnOrderPanel from "$lib/stats/TurnOrderPanel.svelte";
	import RecordsPanel from "$lib/stats/RecordsPanel.svelte";
	import YieldsStatsPanel from "$lib/stats/YieldsStatsPanel.svelte";
	import { barChartHeight } from "$lib/stats/charts/helpers";
	import {
		ARCHETYPE_EMPTY_MESSAGE,
		TRAIT_EMPTY_MESSAGE,
		startingArchetypeWinLossOption,
		startingTraitWinLossOption,
		visibleTraitRowCount,
	} from "$lib/stats/charts/leaders";
	import { nationWinLossStackedOption } from "$lib/stats/charts/nations";
	import {
		WONDER_EMPTY_MESSAGE,
		wonderOverviewOption,
	} from "$lib/stats/charts/wonders";
	import {
		AVATAR_LABEL_SIZE,
		casterCastsByDayOption,
		casterLeaderboardOption,
		playerPicksOption,
		standingsOption,
	} from "$lib/tournament/stats-charts";
	import { loadCircularAvatars } from "$lib/utils/avatars";
	import type { PageData } from "./$types";
	import {
		CHART_GRID_CLASS,
		TAB_BAR_CLASS,
		TAB_TRIGGER_CLASS,
	} from "$lib/ui/classes";

	let { data }: { data: PageData } = $props();

	// Standings rows. Uses the combined cross-division ranking when present (swiss
	// onward), else the concatenated per-division standings (setup-phase admin
	// preview); only players who have played at least one game are shown.
	const standingsRows = $derived(
		(
			data.competition.standings.combined_qualifier_ranking ?? [
				...data.competition.standings.divisions.A.standings,
				...data.competition.standings.divisions.B.standings,
			]
		).filter((r) => r.wins + r.losses >= 1),
	);
	const casters = $derived(data.competition.caster_leaderboard);
	// Both caster charts show the six most active by default; the checkbox opens
	// them to everyone. The leaderboard arrives sorted, so the six are its first
	// rows and keep the colors they have in the full list.
	const TOP_CASTERS = 6;
	let topCastersOnly = $state(true);
	const shownCasters = $derived(
		topCastersOnly ? casters.slice(0, TOP_CASTERS) : casters,
	);
	const playerPicks = $derived(data.competition.player_picks);

	// Match list — the shared match table pointed at the layout's match load
	// (all matches, byes filtered by toMatchRows), with the game facts columns.
	// Default order is the global match number; headers re-sort. The live slot
	// maps back the pending rows' names (completed rows carry their snapshot).
	const slotMaps = $derived(buildSlotMaps(data.standings, data.bracket));
	const matchColumns = pickColumns(["number", "matchup", "time", "game"]);
	// The tournament-wide UTC/local clock the [slug] layout owns and the header
	// toggle drives — shown on Stats too, so the scheduled times here have to
	// follow it rather than pin to local.
	const clock = getZoneClock();
	// A status segment facets the list through MatchTableState.filters.
	// Completed by default — the list's job is finding played games — with the
	// other buckets one segment away. "All" is the empty selection filterMatchRows
	// already reads as "no filter", so the segment carries no special case.
	let matchesTableState = $state<MatchTableState>({
		sortColumn: "number",
		sortDirection: "asc",
		filters: ["completed"],
	});
	const allMatchRows = $derived(toMatchRows(data.matches));
	// One bucket at a time, All first. Labels reuse the shared status wording;
	// unscheduled has no badge label (deliberately — see MATCH_STATUS_LABEL), so
	// it's named here.
	type MatchStatusSegment = MatchStatusGroup | "all";
	const STATUS_SEGMENTS: Array<{ key: MatchStatusSegment; label: string }> = [
		{ key: "all", label: "All" },
		{ key: "completed", label: MATCH_STATUS_LABEL.completed },
		{ key: "in_progress", label: MATCH_STATUS_LABEL.in_progress },
		{ key: "scheduled", label: MATCH_STATUS_LABEL.scheduled },
		{ key: "unscheduled", label: "Unscheduled" },
	];
	// The lit segment reads back out of filters rather than shadowing it in a
	// second state field, so the control can never disagree with the table.
	const activeStatus = $derived<MatchStatusSegment>(
		STATUS_SEGMENTS.find((s) => s.key === matchesTableState.filters[0])?.key ??
			"all",
	);
	function selectStatus(key: MatchStatusSegment) {
		matchesTableState.filters = key === "all" ? [] : [key];
	}
	const statusCounts = $derived.by(() => {
		const counts: Partial<Record<MatchStatusSegment, number>> = {
			all: allMatchRows.length,
		};
		for (const row of allMatchRows) {
			const group = matchStatusGroup(row.match);
			if (group !== null) counts[group] = (counts[group] ?? 0) + 1;
		}
		return counts;
	});
	const matchRows = $derived(
		sortMatchRows(
			filterMatchRows(allMatchRows, matchesTableState.filters),
			matchesTableState.sortColumn,
			matchesTableState.sortDirection,
			{ slotLabels: slotMaps.labels },
		),
	);
	const nationWinRate = $derived(data.games.nationWinRate);
	const startingArchetypes = $derived(data.games.startingArchetypeWinRate);
	const startingTraits = $derived(data.games.startingTraitWinRate);
	const wonders = $derived(data.games.wonderStats);

	// Circular avatar images for the players/casters axis labels, rasterized
	// client-side from the Discord CDN (ECharts rich-text labels can't round
	// remote images — see $lib/utils/avatars). Undefined until loaded: the
	// charts first render name-only labels, then rebuild with avatars.
	let standingsAvatars = $state<(string | undefined)[]>();
	let casterAvatars = $state<(string | undefined)[]>();
	let playerPicksAvatars = $state<(string | undefined)[]>();
	// Shared $effect body: rasterize the rows' avatars and assign on resolve.
	// Returns the effect cleanup, whose stale flag drops a late resolution
	// after the rows change (navigation, data refresh).
	function trackAvatars(
		rows: { avatar_url: string | null }[],
		// eslint-disable-next-line no-unused-vars -- callback signature
		assign: (imgs: (string | undefined)[]) => void,
	) {
		let stale = false;
		void loadCircularAvatars(
			rows.map((r) => r.avatar_url),
			AVATAR_LABEL_SIZE,
		).then((imgs) => {
			if (!stale) assign(imgs);
		});
		return () => {
			stale = true;
		};
	}
	$effect(() =>
		trackAvatars(standingsRows, (imgs) => (standingsAvatars = imgs)),
	);
	$effect(() =>
		trackAvatars(playerPicks, (imgs) => (playerPicksAvatars = imgs)),
	);
	$effect(() => trackAvatars(casters, (imgs) => (casterAvatars = imgs)));
	const shownCasterAvatars = $derived(
		casterAvatars?.slice(0, shownCasters.length),
	);

	// The active tab lives in ?category (controlled: value derived from the
	// URL, change → goto), mirroring the user-stats subtabs (StatsView) so a
	// tab is deep-linkable and survives refresh.
	const TABS = [
		"matches",
		"players",
		"nations",
		"leaders",
		"wonders",
		"families",
		"family-fielded",
		"yields",
		"length",
		"turn-order",
		"records",
		"casters",
	] as const;
	type StatsTab = (typeof TABS)[number];
	const tab = $derived.by<StatsTab>(() => {
		const fromUrl = page.url.searchParams.get("category");
		return TABS.find((t) => t === fromUrl) ?? "matches";
	});

	async function onTabChange(value: string) {
		const next = new URL(page.url);
		next.searchParams.set("category", value);
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- search-param-only update on the current route; URL objects are SvelteKit's documented dynamic-nav API
		await goto(next, { replaceState: true, keepFocus: true, noScroll: true });
	}

	// The Records tab's own fetch, built the way the other two surfaces build
	// theirs: $derived.by reading the corpus *eagerly*, so the panel is handed a
	// new closure whenever this page is handed a different tournament. A plain
	// arrow would be a closure the page never rebuilds, and the panel keeps the
	// payload its current closure produced — so it would go on showing the
	// tournament it was mounted on. That also covers an invalidateAll from the
	// layout's settings popover: a mutation bumps updated_at, which is in the
	// cache key, so the boards in hand are stale and worth refetching.
	const loadRecords = $derived.by(() => {
		const tournamentId = data.tournament.tournament_id;
		return () => cloudApi.getTournamentRecords(tournamentId);
	});
</script>

<Tabs.Root value={tab} onValueChange={onTabChange}>
	<!-- Tabs live inside the raised panel, matching the user-stats page;
	     the list is a floating chip bar. -->
	<div
		class="rounded-lg p-4"
		style="background-color: rgb(var(--color-surface-raised));"
	>
		<Tabs.List class={TAB_BAR_CLASS}>
			<Tabs.Trigger value="matches" class={TAB_TRIGGER_CLASS}
				>Matches</Tabs.Trigger
			>
			<Tabs.Trigger value="players" class={TAB_TRIGGER_CLASS}
				>Players</Tabs.Trigger
			>
			<Tabs.Trigger value="nations" class={TAB_TRIGGER_CLASS}
				>Nations</Tabs.Trigger
			>
			<Tabs.Trigger value="leaders" class={TAB_TRIGGER_CLASS}
				>Leaders</Tabs.Trigger
			>
			<Tabs.Trigger value="wonders" class={TAB_TRIGGER_CLASS}
				>Wonders</Tabs.Trigger
			>
			<Tabs.Trigger value="families" class={TAB_TRIGGER_CLASS}
				>Families</Tabs.Trigger
			>
			<Tabs.Trigger value="family-fielded" class={TAB_TRIGGER_CLASS}
				>Families fielded</Tabs.Trigger
			>
			<Tabs.Trigger value="yields" class={TAB_TRIGGER_CLASS}
				>Yields</Tabs.Trigger
			>
			<Tabs.Trigger value="length" class={TAB_TRIGGER_CLASS}
				>Game length</Tabs.Trigger
			>
			<Tabs.Trigger value="turn-order" class={TAB_TRIGGER_CLASS}
				>Turn order</Tabs.Trigger
			>
			<Tabs.Trigger value="records" class={TAB_TRIGGER_CLASS}
				>Records</Tabs.Trigger
			>
			<Tabs.Trigger value="casters" class={TAB_TRIGGER_CLASS}
				>Casters</Tabs.Trigger
			>
		</Tabs.List>

		<!-- Matches — every match as a sortable list (default: match-number
		     order, completed via the status switch), each side showing its
		     nation crest + starting-ruler archetype glyph and the winner
		     emphasized, with a per-row link to the uploaded game. The list form
		     of the brackets, for finding and opening games. -->
		<Tabs.Content value="matches">
			<section class="mb-8">
				<h2 class="mb-3 text-base font-bold text-tan">Matches</h2>
				<!-- Status switch: one bucket at a time with its count. All comes
				     first so widening back out is one click from anywhere. -->
				<SegmentedSwitch
					items={STATUS_SEGMENTS.map((seg) => ({
						key: seg.key,
						label: seg.label,
						count: statusCounts[seg.key] ?? 0,
					}))}
					value={activeStatus}
					onChange={(key) => selectStatus(key)}
					ariaLabel="Match status"
					class="mb-3 w-fit"
				/>
				<MatchTable
					columns={matchColumns}
					rows={matchRows}
					zone={clock.zone}
					tournament={data.tournament}
					user={null}
					slotLabels={slotMaps.labels}
					slotUserIds={slotMaps.userIds}
					slotSlugs={slotMaps.slugs}
					slotAvatars={slotMaps.avatars}
					sortColumn={matchesTableState.sortColumn}
					sortDirection={matchesTableState.sortDirection}
					onSort={(key) => toggleMatchSort(matchesTableState, key)}
					emptyMessage={matchesTableState.filters.length > 0
						? "No matches with the selected status."
						: "No matches yet."}
				/>
			</section>
		</Tabs.Content>

		<!-- Players — standings + per-player nation picks (Plane A) -->
		<Tabs.Content value="players">
			<div class={CHART_GRID_CLASS}>
				<section class="mb-8">
					<h2 class="mb-3 text-base font-bold text-tan">Standings</h2>
					{#if standingsRows.length > 0}
						<ChartContainer
							option={standingsOption(standingsRows, standingsAvatars)}
							height={barChartHeight(standingsRows.length)}
							title="Standings"
						/>
					{:else}
						<p class="p-8 text-center italic text-tan opacity-60">
							No games played yet.
						</p>
					{/if}
				</section>

				<section class="mb-8">
					<h2 class="mb-3 text-base font-bold text-tan">Nation picks</h2>
					{#if playerPicks.length > 0}
						<ChartContainer
							option={playerPicksOption(playerPicks, playerPicksAvatars)}
							height={barChartHeight(playerPicks.length)}
							title="Nation picks"
						/>
					{:else}
						<p class="p-8 text-center italic text-tan opacity-60">
							No completed games yet.
						</p>
					{/if}
				</section>
			</div>
		</Tabs.Content>

		<!-- Nations — nation win rate (Plane B1) -->
		<Tabs.Content value="nations">
			<section class="mb-8">
				<h2 class="mb-3 text-base font-bold text-tan">Nation win rate</h2>
				{#if nationWinRate.length > 0}
					<ChartContainer
						option={nationWinLossStackedOption(data.games)}
						height={barChartHeight(nationWinRate.length)}
						title="Nation win rate"
					/>
				{:else}
					<p class="p-8 text-center italic text-tan opacity-60">
						No completed games yet.
					</p>
				{/if}
			</section>
		</Tabs.Content>

		<!-- Leaders — the starting leader each player was dealt (Plane B1):
		     archetype and the traits they began with, each as games played split
		     by outcome; then every leader the field actually had, counted and cut
		     by when each took the throne. That section is the same component the
		     stats catalog's Leaders panel renders, so the two pages can't drift on
		     what a band means or on which counts it prints. -->
		<Tabs.Content value="leaders">
			<div class={CHART_GRID_CLASS}>
				<section class="mb-8">
					<h2 class="mb-3 text-base font-bold text-tan">Starting archetype</h2>
					{#if startingArchetypes.length > 0}
						<ChartContainer
							option={startingArchetypeWinLossOption(data.games)}
							height={barChartHeight(startingArchetypes.length)}
							title="Starting archetype"
						/>
					{:else}
						<p class="p-8 text-center italic text-tan opacity-60">
							{ARCHETYPE_EMPTY_MESSAGE}
						</p>
					{/if}
				</section>

				<!-- The bar before this one counts one leader per seat; this one
				     counts all of them, in the same unit, so the two read against
				     each other. -->
				<section class="mb-8">
					<h2 class="mb-3 text-base font-bold text-tan">Leader archetypes</h2>
					<LeaderArchetypesPanel bundle={data.games} />
				</section>

				<section class="mb-8">
					<h2 class="mb-3 text-base font-bold text-tan">
						Starting leader traits
					</h2>
					{#if startingTraits.length > 0}
						<ChartContainer
							option={startingTraitWinLossOption(data.games)}
							height={barChartHeight(visibleTraitRowCount(data.games))}
							title="Starting leader traits"
						/>
					{:else}
						<p class="p-8 text-center italic text-tan opacity-60">
							{TRAIT_EMPTY_MESSAGE}
						</p>
					{/if}
				</section>
			</div>
		</Tabs.Content>

		<!-- Wonders — when each wonder lands (a P25–P75 bar colored by the
		     builders' outcome) and how often the players who could build it did
		     (Plane B1). -->
		<Tabs.Content value="wonders">
			<section class="mb-8">
				<h2 class="mb-3 text-base font-bold text-tan">Wonder built win rate</h2>
				{#if wonders.length > 0}
					<ChartContainer
						option={wonderOverviewOption(data.games)}
						height={barChartHeight(wonders.length)}
						title="Wonder built win rate"
					/>
				{:else}
					<p class="p-8 text-center italic text-tan opacity-60">
						{WONDER_EMPTY_MESSAGE}
					</p>
				{/if}
			</section>
		</Tabs.Content>

		<!-- Families — which class ran the capital, then which classes each
		     nation's players run and the city footprint behind each. The same
		     panel the player page uses, pointed at the tournament's games
		     (Plane B1). -->
		<Tabs.Content value="families">
			<FamilyStatsPanel bundle={data.games} />
		</Tabs.Content>

		<!-- Which families this event's field refuses to put on the board — a
		     choice measured against the pool's chance level, where the Families
		     tab beside it measures outcomes. -->
		<Tabs.Content value="family-fielded">
			<FamilyKeepsPanel bundle={data.games} />
		</Tabs.Content>

		<!-- Yields — per-turn yield curves across the tournament's games
		     (Plane B1). Focal is every human, so an unsplit sample is one
		     player-game, not one game; the split cohorts are games. -->
		<Tabs.Content value="yields">
			<YieldsStatsPanel bundle={data.games} countLabel="Players" />
		</Tabs.Content>

		<!-- Game length — how long this event's matches ran (Plane B1). The one
		     panel here with no countLabel: turn count belongs to the game, so its
		     denominator is games on every surface, where Yields and Records count
		     the seats this corpus's all-humans focal set admits. -->
		<Tabs.Content value="length">
			<GameLengthPanel bundle={data.games} />
		</Tabs.Content>

		<!-- Turn order — how the field fared by where each player sat in the
		     turn order. The same panel the stats catalog renders; its counts are
		     one per human seat, so Players, as on Yields and Records. -->
		<Tabs.Content value="turn-order">
			<TurnOrderPanel bundle={data.games} countLabel="Players" />
		</Tabs.Content>

		<!-- Records — the biggest number on each yield across the tournament's
		     games, and who posted it (Plane B1). Its own fetch, spent when this
		     tab opens: the boards are not in the bundle the page loads. No
		     toolbarFlush, matching how this page renders Yields. -->
		<Tabs.Content value="records">
			<RecordsPanel
				load={loadRecords}
				active={tab === "records"}
				countLabel="Players"
			/>
		</Tabs.Content>

		<!-- Casters — casts by date over the caster leaderboard (Plane A). One
		     checkbox trims both to the top six; it only appears when there are
		     more than six to trim. -->
		<Tabs.Content value="casters">
			{#if casters.length > TOP_CASTERS}
				<div class="mb-3">
					<Checkbox bind:checked={topCastersOnly} label="Top {TOP_CASTERS}" />
				</div>
			{/if}
			<section class="mb-8">
				<h2 class="mb-3 text-base font-bold text-tan">Casts by date</h2>
				{#if shownCasters.length > 0}
					<ChartContainer
						option={casterCastsByDayOption(
							shownCasters,
							shownCasterAvatars,
							data.matches,
							slotMaps.labels,
							clock.zone,
							Date.now(),
						)}
						height={barChartHeight(shownCasters.length)}
						title="Casts by date"
					/>
				{:else}
					<p class="p-8 text-center italic text-tan opacity-60">
						No casters recorded yet.
					</p>
				{/if}
			</section>

			<section class="mb-8">
				<h2 class="mb-3 text-base font-bold text-tan">Caster leaderboard</h2>
				{#if shownCasters.length > 0}
					<ChartContainer
						option={casterLeaderboardOption(shownCasters, shownCasterAvatars)}
						height={barChartHeight(shownCasters.length)}
						title="Caster leaderboard"
					/>
				{:else}
					<p class="p-8 text-center italic text-tan opacity-60">
						No casters recorded yet.
					</p>
				{/if}
			</section>
		</Tabs.Content>
	</div>
</Tabs.Root>
