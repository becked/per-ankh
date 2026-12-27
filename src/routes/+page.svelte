<script lang="ts">
	import { resolve } from "$app/paths";
	import { page } from "$app/state";
	import DiscordLoginButton from "$lib/DiscordLoginButton.svelte";
	import DiscordMark from "$lib/ui/DiscordMark.svelte";
	import ProfileLink from "$lib/ProfileLink.svelte";
	import SpriteIcon from "$lib/game-detail/SpriteIcon.svelte";
	import FeaturedGameBand from "$lib/games/FeaturedGameBand.svelte";
	import { gameBand, matchBand } from "$lib/games/featured-band";
	import FeaturedScreenshotStrip from "$lib/screenshots/FeaturedScreenshotStrip.svelte";
	import CommunityToolsPanel from "$lib/home/CommunityToolsPanel.svelte";
	import FeedPanel from "$lib/home/FeedPanel.svelte";
	import HomeStatsPanel from "$lib/home/HomeStatsPanel.svelte";
	import LiveUpcomingList from "$lib/home/LiveUpcomingList.svelte";
	import NextMatchRow from "$lib/home/NextMatchRow.svelte";
	import RecentGamesPanel from "$lib/home/RecentGamesPanel.svelte";
	import SeasonPanel from "$lib/home/SeasonPanel.svelte";
	import SuggestedOpponentsPanel from "$lib/home/SuggestedOpponentsPanel.svelte";
	import UploadPrompt from "$lib/home/UploadPrompt.svelte";
	import YourSeason from "$lib/home/YourSeason.svelte";
	import {
		homeArchetypeRows,
		homeCapitalFamilyRows,
		homeNationPickRateRows,
	} from "$lib/home/home-stats";
	import { nowMs } from "$lib/stores/now.svelte";
	import { synthesizeChampionshipPlaceholders } from "$lib/tournament/bracket-placeholders";
	import { FEATURED_TOURNAMENT_LABEL } from "$lib/tournament/featured";
	import { matchSortInstant } from "$lib/tournament/matches-table";
	import { pickNextMatch } from "$lib/tournament/next-match";
	import { liveAndUpcoming } from "$lib/tournament/schedule";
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
	const stats = $derived.by(() => {
		const summary = data.homeSummary;
		if (!summary) return null;
		return {
			nationPickRate: homeNationPickRateRows(summary),
			capitalFamily: homeCapitalFamilyRows(summary),
			archetype: homeArchetypeRows(summary),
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

	// LiveUpcomingList reserves the height of this many rows.
	const MAX_SITTINGS = 3;

	// The tournament panel's live and upcoming sittings, live ones first. The
	// viewer's next match has its own row there. Reactive via nowMs(): a sitting
	// crosses upcoming → live → gone without a refetch.
	const sittings = $derived.by(() => {
		if (!tournament) return [];
		const { live, upcoming } = liveAndUpcoming(tournament.matches, nowMs());
		return [
			...live.map((sitting) => ({ sitting, live: true })),
			...upcoming.map((sitting) => ({ sitting, live: false })),
		]
			.filter((s) => s.sitting.match.match_id !== nextMatch?.match_id)
			.slice(0, MAX_SITTINGS);
	});

	const phone = $derived(phoneLayout.current);
</script>

<!--
	Each panel is a snippet, because the two desktop layouts and the phone's
	column place the same ones differently. One with nothing to show renders
	nothing, and its neighbour takes the room.
-->

<!-- The tournament's panel, the viewer's next match over the live and
     upcoming ones. Signed out, only the latter. -->
{#snippet tournamentPanel()}
	{#if tournament && (nextMatch || sittings.length > 0)}
		<!-- The clouds of the tournament's title picture, mirrored both ways so
		     they repeat without a seam. -->
		<section
			class="flex flex-col gap-3 rounded-lg bg-surface bg-[url('/tournament-clouds.webp')] p-3"
		>
			<!-- Panel's title, between two laurels. -->
			<h2 class="text-base font-bold text-tan">
				<a
					href={resolve("/tournaments/[slug]", {
						slug: tournament.tournament.slug,
					})}
					class="inline-flex items-center gap-0.5 hover:text-orange"
				>
					<span class="flex w-6 flex-none">
						<SpriteIcon
							category="icons"
							value="VICTORY_HIGHLIGHTED"
							size={24}
						/>
					</span>
					{FEATURED_TOURNAMENT_LABEL}
					<span class="flex w-6 flex-none">
						<SpriteIcon
							category="icons"
							value="VICTORY_HIGHLIGHTED"
							size={24}
						/>
					</span>
				</a>
			</h2>
			<!-- The boxes stop at a laptop's width. Past it, only the clouds grow. -->
			<div class="mx-auto flex w-full max-w-[90rem] flex-col gap-3">
				{#if nextMatch && user}
					<NextMatchRow
						tournament={tournament.tournament}
						match={nextMatch}
						bracket={tournament.bracket}
						slots={tournament.slots}
						{user}
					/>
				{/if}
				{#if sittings.length > 0}
					<LiveUpcomingList
						tournament={tournament.tournament}
						bracket={tournament.bracket}
						{sittings}
						slots={tournament.slots}
						sideBySide={user != null}
					/>
				{/if}
			</div>
		</section>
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

{#snippet suggestedOpponents()}
	{#if user && data.opponents.length > 0}
		<SuggestedOpponentsPanel opponents={data.opponents} {user} />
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
	<RecentGamesPanel
		yours={data.yourGames?.games ?? []}
		everyone={data.recentGames}
	/>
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
					shows. Signed out, it is the header menu's Sign in, sized as a call to
					action.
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
					{#if user}
						{@render tournamentPanel()}
						{@render yourLatestSave()}
					{:else}
						{@render latestTournamentGame()}
						{@render tournamentPanel()}
					{/if}
					{@render suggestedOpponents()}
					{#if user}
						{@render recentGames()}
					{/if}
					{@render season()}
					{@render videosAndArticles()}
					{#if !user}
						{@render recentGames()}
						{@render globalStats()}
					{/if}
				{:else if user}
					{@render tournamentPanel()}
					{@render yourLatestSave()}
					<div class="grid items-start gap-4 lg:grid-cols-2">
						<div class="flex min-w-0 flex-col gap-4">
							{@render season()}
							{@render recentGames()}
						</div>
						<div class="flex min-w-0 flex-col gap-4">
							{@render suggestedOpponents()}
							<CommunityToolsPanel />
							{@render videosAndArticles()}
						</div>
					</div>
				{:else}
					{#if data.latestTournamentGame || sittings.length > 0}
						<div
							class="grid gap-4 {data.latestTournamentGame &&
							sittings.length > 0
								? 'lg:grid-cols-2'
								: ''}"
						>
							{@render latestTournamentGame()}
							{@render tournamentPanel()}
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
