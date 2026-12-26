<script lang="ts">
	import { page } from "$app/state";
	import { resolve } from "$app/paths";
	import DiscordLoginButton from "$lib/DiscordLoginButton.svelte";
	import DiscordMark from "$lib/ui/DiscordMark.svelte";
	import ProfileLink from "$lib/ProfileLink.svelte";
	import RecentSaveCard from "$lib/RecentSaveCard.svelte";
	import FeaturedGameBand from "$lib/games/FeaturedGameBand.svelte";
	import { gameBand, matchBand } from "$lib/games/featured-band";
	import FeaturedScreenshotStrip from "$lib/screenshots/FeaturedScreenshotStrip.svelte";
	import CommunityToolsPanel from "$lib/home/CommunityToolsPanel.svelte";
	import FeaturedTournamentPanel from "$lib/home/FeaturedTournamentPanel.svelte";
	import FeedPanel from "$lib/home/FeedPanel.svelte";
	import HomeStatsPanel from "$lib/home/HomeStatsPanel.svelte";
	import NextMatchPanel from "$lib/home/NextMatchPanel.svelte";
	import SeasonPanel from "$lib/home/SeasonPanel.svelte";
	import UploadPrompt from "$lib/home/UploadPrompt.svelte";
	import WaitingPanel from "$lib/home/WaitingPanel.svelte";
	import YourSeason from "$lib/home/YourSeason.svelte";
	import {
		homeArchetypeRows,
		homeCapitalFamilyRows,
		homeNationPickRateRows,
		homeRecordRows,
	} from "$lib/home/home-stats";
	import { synthesizeChampionshipPlaceholders } from "$lib/tournament/bracket-placeholders";
	import { matchSortInstant } from "$lib/tournament/matches-table";
	import { pickNextMatch } from "$lib/tournament/next-match";
	import { buildSlotMaps } from "$lib/tournament/slot-identity";
	import { DISCORD_SIGN_IN_BTN } from "$lib/ui/classes";
	import Panel from "$lib/ui/Panel.svelte";
	import type { PageData } from "./$types";
	import PageLayout from "$lib/ui/PageLayout.svelte";
	import { phoneLayout } from "$lib/ui/phone-layout.svelte";

	let { data }: { data: PageData } = $props();

	const user = $derived(page.data.user);

	// The stats panel's three lists, built together or not at all — the payload
	// is one envelope, so there is no state where one of them has data. A cache
	// miss (or a failed fetch) is `null`, and the page drops the whole panel.
	// The records are a fourth card, for signed-in viewers.
	const stats = $derived.by(() => {
		const summary = data.homeSummary;
		if (!summary) return null;
		return {
			nationPickRate: homeNationPickRateRows(summary),
			capitalFamily: homeCapitalFamilyRows(summary),
			archetype: homeArchetypeRows(summary),
			records: user ? homeRecordRows(data.homeRecords ?? []) : [],
		};
	});

	// The featured tournament with its slot maps. The standings list the Swiss
	// slots only; a pending championship match's sides are championship slots,
	// which only the bracket names.
	const tournament = $derived.by(() => {
		if (!data.featured) return null;
		const { standings, bracket } = data.featured;
		return { ...data.featured, slots: buildSlotMaps(standings, bracket) };
	});

	const nextMatch = $derived(
		tournament
			? pickNextMatch(
					[
						...tournament.matches,
						...synthesizeChampionshipPlaceholders(tournament.bracket),
					],
					tournament.slots.userIds,
					user?.user_id ?? null,
					matchSortInstant,
				)
			: null,
	);

	const phone = $derived(phoneLayout.current);

	// Signed in on desktop, the tournament sits beside the latest save. With no
	// band to sit beside, it goes in the right column.
	const latestBesideTournament = $derived(
		data.yourGames?.latest != null && data.featured != null,
	);
</script>

<!--
	Each panel is a snippet, because the two desktop layouts and the phone's
	column place the same ones differently. One with nothing to show renders
	nothing, and its neighbour takes the room.
-->

{#snippet yourNextMatch()}
	{#if tournament && nextMatch && user}
		<NextMatchPanel
			tournament={tournament.tournament}
			match={nextMatch}
			bracket={tournament.bracket}
			slots={tournament.slots}
			{user}
		/>
	{/if}
{/snippet}

{#snippet yourLatestSave()}
	{#if data.yourGames?.latest}
		{@const { game, map_version } = data.yourGames.latest}
		<FeaturedGameBand
			heading="Your latest save"
			{...gameBand(game)}
			{game}
			mapVersion={map_version}
		/>
	{:else if data.yourGames?.hasNoGames && !phone}
		<!-- Uploading isn't offered on a phone (#454). -->
		<UploadPrompt />
	{/if}
{/snippet}

{#snippet latestTournamentGame()}
	{#if data.latestTournamentGame}
		<FeaturedGameBand
			heading="Latest tournament game"
			{...matchBand(data.latestTournamentGame)}
			game={data.latestTournamentGame.game}
			mapVersion={data.latestTournamentGame.map_version}
		/>
	{/if}
{/snippet}

{#snippet yourLatestGames()}
	{#if data.yourGames && data.yourGames.games.length > 0}
		<Panel
			title="Your latest games"
			link={{
				label: "All your games",
				href: `${resolve("/games")}?list=yours`,
			}}
		>
			<div class="grid grid-cols-1 gap-3">
				{#each data.yourGames.games as game (game.game_id)}
					<RecentSaveCard {game} />
				{/each}
			</div>
		</Panel>
	{/if}
{/snippet}

{#snippet waitingForYou()}
	{#if user && (data.predictions || data.opponents.length > 0)}
		<WaitingPanel
			predictions={data.predictions}
			opponents={data.opponents}
			{user}
		/>
	{/if}
{/snippet}

{#snippet featuredTournament()}
	{#if tournament}
		<FeaturedTournamentPanel
			tournament={tournament.tournament}
			bracket={tournament.bracket}
			standings={tournament.standings}
			matches={tournament.matches}
			slots={tournament.slots}
		/>
	{/if}
{/snippet}

{#snippet season()}
	<SeasonPanel
		players={data.seasonPlayers}
		seasonLabel={data.season.label}
		viewerId={user?.user_id ?? null}
		yourSeason={data.yourSeason ? yourSeason : undefined}
	/>
{/snippet}

{#snippet yourSeason()}
	{#if data.yourSeason}
		<YourSeason
			displayName={data.yourSeason.displayName}
			avatarUrl={data.yourSeason.avatarUrl}
			rank={data.yourSeason.rank}
			games={data.yourSeason.games}
			allTimeGames={data.yourSeason.allTimeGames}
			winRate={data.yourSeason.winRate}
			cognomen={data.yourSeason.cognomen}
			seasonUntil={data.season.until}
		/>
	{/if}
{/snippet}

{#snippet recentGames()}
	<Panel
		title="Recent games"
		link={{ label: "All games", href: resolve("/games") }}
	>
		{#if data.recentGames.length === 0}
			<p class="text-sm text-tan opacity-70">
				No public saves yet. Be the first — upload a save and toggle visibility
				to public.
			</p>
		{:else}
			<div class="grid grid-cols-1 gap-3">
				{#each data.recentGames as game (game.game_id)}
					<RecentSaveCard {game} />
				{/each}
			</div>
		{/if}
	</Panel>
{/snippet}

{#snippet videosAndArticles()}
	{#if data.feed.length > 0}
		<FeedPanel items={data.feed} signedIn={user != null} />
	{/if}
{/snippet}

{#snippet globalStats()}
	{#if stats}
		<HomeStatsPanel
			nationPickRate={stats.nationPickRate}
			capitalFamily={stats.capitalFamily}
			archetype={stats.archetype}
			records={stats.records}
		/>
	{/if}
{/snippet}

<!-- The curated strip: only admin-starred screenshots, so it is empty until an
     admin stars one. -->
{#snippet screenshots()}
	{#if data.screenshots.length > 0}
		<Panel title="Screenshots">
			<FeaturedScreenshotStrip screenshots={data.screenshots} />
		</Panel>
	{/if}
{/snippet}

<main class="isolate flex flex-1 flex-col overflow-hidden">
	<div class="flex-1 overflow-y-auto px-4 pb-8 pt-4">
		<PageLayout track="full">
			<div class="flex flex-col gap-4">
				<!--
			The call to action, on one narrow full-width row: the pitch on the left,
			the action on the right, stacking on mobile. Both viewers get the band.
			Only the action differs: sign in, or a link to your own profile.
			-->
				<section
					class="flex flex-col gap-3 rounded-lg px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:gap-6 sm:px-6"
					style="background-color: rgb(var(--color-surface-raised));"
				>
					<!--
					Pitch + pills travel together as the left cluster, a fixed `sm:gap-8`
					apart, so the pills read as part of the pitch instead of floating in
					the middle. All the row's slack lands between this cluster and the
					action (the section's `justify-between`), which keeps the pitch→pills
					spacing identical at every window width.
					-->
					<div
						class="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-center sm:gap-8"
					>
						<div class="min-w-0">
							<h1 class="text-xl font-bold text-gray-200 sm:text-2xl">
								Parse, analyze and share your Old World games
							</h1>
							<p class="mt-1 text-sm text-tan opacity-90">
								Upload save files and explore every detail of your games.{user
									? ""
									: " Sign in with Discord to get started."}
							</p>
						</div>

						<!--
						The three feature pills. A vertical list at this size: the band is a
						third the height of the panel they used to sit in as a wrapping row,
						and stacked they fill it instead of forcing it taller.
						-->
						<div
							class="flex shrink-0 flex-col gap-1 text-xs font-semibold text-tan"
						>
							<span class="flex items-center gap-1.5">
								<svg
									xmlns="http://www.w3.org/2000/svg"
									class="h-3.5 w-3.5 text-orange"
									fill="none"
									viewBox="0 0 24 24"
									stroke="currentColor"
									stroke-width="2"
									aria-hidden="true"
								>
									<path
										stroke-linecap="round"
										stroke-linejoin="round"
										d="M2.25 18L9 11.25l4.306 4.307a11.95 11.95 0 015.814-5.519l2.74-1.22m0 0l-5.94-2.281m5.94 2.28l-2.28 5.941"
									/>
								</svg>
								Interactive charts
							</span>
							<span class="flex items-center gap-1.5">
								<svg
									xmlns="http://www.w3.org/2000/svg"
									class="h-3.5 w-3.5 text-orange"
									fill="none"
									viewBox="0 0 24 24"
									stroke="currentColor"
									stroke-width="2"
									aria-hidden="true"
								>
									<path
										stroke-linecap="round"
										stroke-linejoin="round"
										d="M15 10.5a3 3 0 11-6 0 3 3 0 016 0z"
									/>
									<path
										stroke-linecap="round"
										stroke-linejoin="round"
										d="M19.5 10.5c0 7.142-7.5 11.25-7.5 11.25S4.5 17.642 4.5 10.5a7.5 7.5 0 1115 0z"
									/>
								</svg>
								Explorable map
							</span>
							<span class="flex items-center gap-1.5">
								<svg
									xmlns="http://www.w3.org/2000/svg"
									class="h-3.5 w-3.5 text-orange"
									fill="none"
									viewBox="0 0 24 24"
									stroke="currentColor"
									stroke-width="2"
									aria-hidden="true"
								>
									<path
										stroke-linecap="round"
										stroke-linejoin="round"
										d="M7.217 10.907a2.25 2.25 0 100 2.186m0-2.186c.18.324.283.696.283 1.093s-.103.77-.283 1.093m0-2.186l9.566-5.314m-9.566 7.5l9.566 5.314m0 0a2.25 2.25 0 103.935 2.186 2.25 2.25 0 00-3.935-2.186zm0-12.814a2.25 2.25 0 103.933-2.185 2.25 2.25 0 00-3.933 2.185z"
									/>
								</svg>
								Share saves
							</span>
						</div>
					</div>

					<!--
					The action. Signed in, the profile link carries the avatar the header
					shows. Signed out, it is the header's Sign in button, sized as a call
					to action.
					-->
					<div
						class="flex shrink-0 flex-wrap items-center gap-2 self-start sm:self-auto"
					>
						{#if user}
							<ProfileLink
								userId={user.user_id}
								slug={user.slug}
								class="inline-flex items-center gap-2 rounded-md bg-surface px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:text-orange"
							>
								<img
									src={user.avatar_url}
									alt=""
									class="h-6 w-6 rounded-full border border-black"
									width="24"
									height="24"
								/>
								Your Profile
							</ProfileLink>
						{:else}
							<DiscordLoginButton
								label="Sign in with Discord"
								class={DISCORD_SIGN_IN_BTN}
							>
								<DiscordMark class="h-5 w-5" />
							</DiscordLoginButton>
						{/if}
					</div>
				</section>

				{#if phone}
					{@render yourNextMatch()}
					{@render yourLatestSave()}
					{@render latestTournamentGame()}
					{@render waitingForYou()}
					{@render featuredTournament()}
					{@render yourLatestGames()}
					{@render season()}
					{@render videosAndArticles()}
					{@render recentGames()}
					{@render globalStats()}
				{:else if user}
					{@render yourNextMatch()}
					{#if latestBesideTournament}
						<div class="grid gap-4 lg:grid-cols-2">
							{@render yourLatestSave()}
							{@render featuredTournament()}
						</div>
					{:else}
						{@render yourLatestSave()}
					{/if}
					<div class="grid items-start gap-4 lg:grid-cols-2">
						<div class="flex min-w-0 flex-col gap-4">
							{@render season()}
							{@render yourLatestGames()}
							{@render recentGames()}
						</div>
						<div class="flex min-w-0 flex-col gap-4">
							{@render waitingForYou()}
							{#if !latestBesideTournament}
								{@render featuredTournament()}
							{/if}
							<CommunityToolsPanel />
							{@render globalStats()}
							{@render videosAndArticles()}
						</div>
					</div>
				{:else}
					{#if data.latestTournamentGame || data.featured}
						<div
							class="grid gap-4 {data.latestTournamentGame && data.featured
								? 'lg:grid-cols-2'
								: ''}"
						>
							{@render latestTournamentGame()}
							{@render featuredTournament()}
						</div>
					{/if}
					{@render globalStats()}
					<div class="grid items-start gap-4 lg:grid-cols-2">
						{@render recentGames()}
						<div class="flex min-w-0 flex-col gap-4">
							{@render season()}
							<CommunityToolsPanel />
							{@render videosAndArticles()}
						</div>
					</div>
				{/if}
				{@render screenshots()}
				<!-- On desktop the tools are in the right column. -->
				{#if phone}
					<CommunityToolsPanel />
				{/if}
			</div>
		</PageLayout>
	</div>
</main>
