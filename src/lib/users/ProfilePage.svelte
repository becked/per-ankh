<script lang="ts">
	// User home — a tabbed surface (Overview / Stats / Games) over a single
	// scoped corpus. The scope selector (on the tab row) drives every tab.
	// Tab + scope state live in the URL; the bits-ui Tabs are controlled
	// one-directionally (value derived from ?tab, change → goto) to avoid a
	// state↔URL feedback loop.
	//
	// Mounted by both profile routes — /users/[user_id] and /u/[slug]. It never
	// names either: every URL it writes is derived from the current page.url,
	// so the same markup serves whichever one the visitor arrived on.

	import { Tabs } from "bits-ui";
	import { goto } from "$app/navigation";
	import { resolve } from "$app/paths";
	import { page } from "$app/state";
	import { cloudApi } from "$lib/api-cloud";
	import Breadcrumb, { type Crumb } from "$lib/Breadcrumb.svelte";
	import { syncMyFeatured } from "$lib/featured-videos.svelte";
	import SpriteIcon from "$lib/game-detail/SpriteIcon.svelte";
	import UserTournamentsTab from "$lib/tournament/UserTournamentsTab.svelte";
	import AchievementsTab from "$lib/users/AchievementsTab.svelte";
	import GamesTable from "$lib/users/GamesTable.svelte";
	import GuidesTab from "$lib/users/GuidesTab.svelte";
	import OverviewTab from "$lib/users/OverviewTab.svelte";
	import ScopeRow from "$lib/users/ScopeRow.svelte";
	import ScreenshotsTab from "$lib/users/ScreenshotsTab.svelte";
	import SuggestedOpponentsTab from "$lib/users/SuggestedOpponentsTab.svelte";
	import VideosTab from "$lib/users/VideosTab.svelte";
	import { PROFILE_TAB_LABELS } from "$lib/users/profile-tabs";
	import StatsView from "$lib/stats/StatsView.svelte";
	import { nationName } from "$lib/utils/formatting";
	import { pendingUrlOnThisPath } from "$lib/utils/pending-url";
	import type { ProfilePageData } from "$lib/users/profile-load";
	import { TAB_BAR_CLASS, TAB_TRIGGER_CLASS } from "$lib/ui/classes";
	import PageLayout from "$lib/ui/PageLayout.svelte";

	let { data }: { data: ProfilePageData } = $props();

	const bundle = $derived(data.bundle);
	const profile = $derived(data.profile);

	// Writable derived, because the owner's delete removes a tile optimistically
	// — Browser TTL is 7200, so waiting for the round trip would let them keep
	// seeing their own deleted image for up to two hours — while a new load
	// still replaces the list. Which is also what fills it when the tab is
	// first opened: it arrives empty on every other tab.
	let screenshots = $derived(data.screenshots);

	// Seed the shared set the pin on each card reads with the viewer's own
	// featured videos. Only the owner's Videos tab fetches them (see
	// profile-load), so on anyone else's profile — or on another tab — this
	// clears a set nothing renders, and opening that tab seeds it again.
	$effect(() => {
		syncMyFeatured(data.myFeaturedVideos);
	});

	// The Records tab's own fetch — its payload is not in the bundle, so the
	// profile only pays for it when that tab opens. The scope row drives it like
	// every other tab, so the selection is read eagerly here: a closure that
	// read data.scope when called would never be rebuilt, and the panel would
	// keep showing the scope you arrived on.
	const loadRecords = $derived.by(() => {
		const userId = data.profile.user_id;
		const scope = data.scope;
		return () => cloudApi.getUserRecords(userId, { scope });
	});
	const nationOptions = $derived(data.bundle.nations.map((n) => n.nation));

	// Canonical trail: Home › this user. The avatar stays alongside as
	// profile identity; the breadcrumb leaf is the display name.
	const crumbs: Crumb[] = $derived([
		{ label: "Home", href: resolve("/") },
		{ label: profile.display_name },
	]);

	// Profile-card stats — always over every save except challenge runs (from the
	// profile endpoint), independent of the page's scope selector.
	const summary = $derived(profile.summary);
	const DAY_NAMES = [
		"Sunday",
		"Monday",
		"Tuesday",
		"Wednesday",
		"Thursday",
		"Friday",
		"Saturday",
	];
	const favoriteDay = $derived(
		summary.favorite_day_of_week != null
			? DAY_NAMES[summary.favorite_day_of_week]
			: null,
	);
	const winRatePct = $derived(
		summary.win_rate != null ? Math.round(summary.win_rate * 100) : null,
	);

	// An empty library is a fact about the profile, not about the scope or about
	// any one chart's inputs, so the four save-backed tabs say so once and in
	// the same words. Their own empty states stay for what they're worded for —
	// a non-empty corpus filtered or aggregated down to nothing.
	const hasNoGames = $derived(summary.total_games === 0);

	async function onTabChange(value: string) {
		// Compared against the tab the page is heading to, not the one it last
		// rendered: data.tab doesn't change until a pending navigation lands, so
		// a click back to the tab still on screen would read as a no-op while the
		// navigation away from it carried on. Clicking it navigates back to it,
		// which supersedes the pending one. Only a pending navigation on this
		// profile says where the page is heading: one to another page that
		// happens to carry the same ?tab= must not swallow the click.
		const pending = pendingUrlOnThisPath();
		const headingTo =
			pending != null ? pending.searchParams.get("tab") : data.tab;
		if (value === headingTo) return;
		// Built from the same URL, so a scope change still loading carries into
		// the tab switch.
		const next = new URL(pending ?? page.url);
		next.searchParams.set("tab", value);
		// Tab-local params don't carry across tabs.
		if (value !== "stats") next.searchParams.delete("category");
		if (value !== "games") {
			for (const k of ["q", "nation", "result", "date", "sort"]) {
				next.searchParams.delete(k);
			}
		}
		// The scope selector applies to the save-backed tabs; suggested opponents
		// come from the whole rated corpus and ignore it. Dropping it keeps the
		// URL honest about what the page is filtered by.
		if (value === "suggested") next.searchParams.delete("scope");
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- search-param-only update on the current route; URL objects are SvelteKit's documented dynamic-nav API
		await goto(next, { keepFocus: true, noScroll: true });
	}
</script>

<!-- Shared empty state for Overview / Games / Stats / Achievements when the
     library is empty.
     Same type as the tabs' own empty states (GamesTable's), so the Stats tab
     stops being the odd one out in italic brown. -->
{#snippet noGames()}
	<p class="p-8 text-center text-sm text-tan opacity-60">
		{profile.display_name} has not uploaded any games.
	</p>
{/snippet}

<!-- ProfileSkeleton ($lib/users/ProfileSkeleton.svelte) draws the profile
     card row and the tab panel while a navigation to a profile is pending.
     Update it when their layout changes. -->
<div class="flex flex-1 overflow-hidden">
	<main class="isolate flex flex-1 flex-col overflow-hidden">
		<div class="profile-scroll flex-1 overflow-y-auto px-4 pb-8 pt-4">
			<PageLayout track="full">
				<!--
					Profile card: identity (left) + all-time stat boxes (right),
					styled like the / game-card stat panels. The stats are over the
					user's whole library — they do NOT track the scope selector.
				-->
				<div class="mb-4 flex flex-wrap items-center gap-x-6 gap-y-3">
					<div class="flex items-center gap-3">
						<img
							src={profile.avatar_url}
							alt=""
							width="40"
							height="40"
							class="h-10 w-10 rounded-full border-2 border-black"
						/>
						<Breadcrumb {crumbs} class="min-w-0" />
					</div>

					<div class="flex flex-wrap gap-2">
						<div
							class="min-w-[88px] rounded px-2 py-1"
							style="background-color: rgb(var(--color-surface));"
						>
							<p class="mb-0.5 text-[10px] font-bold text-gray-400">Saves</p>
							<p class="text-[10px] font-bold text-bright">
								{summary.total_games}
							</p>
						</div>

						<div
							class="min-w-[88px] rounded px-2 py-1"
							style="background-color: rgb(var(--color-surface));"
						>
							<p class="mb-0.5 text-[10px] font-bold text-gray-400">Win Rate</p>
							<p class="text-[10px] font-bold text-bright">
								{#if winRatePct != null}{winRatePct}%{:else}—{/if}
							</p>
						</div>

						<div
							class="min-w-[88px] rounded px-2 py-1"
							style="background-color: rgb(var(--color-surface));"
						>
							<p
								class="mb-0.5 flex items-center gap-1 text-[10px] font-bold text-gray-400"
							>
								{#if summary.favorite_nation}
									<SpriteIcon
										category="crests"
										value={summary.favorite_nation}
										size={10}
										alt={nationName(summary.favorite_nation)}
									/>
								{/if}
								Favorite Nation
							</p>
							<p class="text-[10px] font-bold text-bright">
								{summary.favorite_nation
									? nationName(summary.favorite_nation)
									: "—"}
							</p>
						</div>

						<div
							class="min-w-[88px] rounded px-2 py-1"
							style="background-color: rgb(var(--color-surface));"
						>
							<p class="mb-0.5 text-[10px] font-bold text-gray-400">
								Favorite Day
							</p>
							<p class="text-[10px] font-bold text-bright">
								{favoriteDay ?? "—"}
							</p>
						</div>
					</div>

					<!-- Scope selector, aligned with the profile card. -->
					<div class="ml-auto">
						<ScopeRow
							collections={data.collections}
							scopeCounts={data.scopeCounts}
							scope={data.scope}
							isOwner={data.isOwner}
						/>
					</div>
				</div>

				<Tabs.Root
					value={data.tab}
					onValueChange={onTabChange}
					class="@container"
				>
					<!-- Tabs live inside the light-brown panel; the list is a floating
					     chip bar matching the stats subtabs. -->
					<div
						class="rounded-lg p-4"
						style="background-color: rgb(var(--color-surface-raised));"
					>
						<Tabs.List class={TAB_BAR_CLASS}>
							<Tabs.Trigger value="overview" class={TAB_TRIGGER_CLASS}
								>{PROFILE_TAB_LABELS.overview}</Tabs.Trigger
							>
							<Tabs.Trigger value="games" class={TAB_TRIGGER_CLASS}
								>{PROFILE_TAB_LABELS.games}</Tabs.Trigger
							>
							{#if data.isTournamentParticipant}
								<Tabs.Trigger value="tournaments" class={TAB_TRIGGER_CLASS}
									>{PROFILE_TAB_LABELS.tournaments}</Tabs.Trigger
								>
							{/if}
							{#if data.hasChannels}
								<Tabs.Trigger value="videos" class={TAB_TRIGGER_CLASS}
									>{PROFILE_TAB_LABELS.videos}</Tabs.Trigger
								>
							{/if}
							{#if data.hasScreenshots}
								<Tabs.Trigger value="screenshots" class={TAB_TRIGGER_CLASS}
									>{PROFILE_TAB_LABELS.screenshots}</Tabs.Trigger
								>
							{/if}
							{#if data.hasGuides}
								<Tabs.Trigger value="guides" class={TAB_TRIGGER_CLASS}
									>{PROFILE_TAB_LABELS.guides}</Tabs.Trigger
								>
							{/if}
							<Tabs.Trigger value="stats" class={TAB_TRIGGER_CLASS}
								>{PROFILE_TAB_LABELS.stats}</Tabs.Trigger
							>
							{#if data.hasAchievements}
								<Tabs.Trigger value="achievements" class={TAB_TRIGGER_CLASS}
									>{PROFILE_TAB_LABELS.achievements}</Tabs.Trigger
								>
							{/if}
							<!-- Owner-only — every other tab on this bar is the same for
						     whoever is looking, so this one owes the owner an answer to
						     "who else can read this?". The trigger looks like its
						     siblings and the note at the foot of the tab gives the
						     answer, rather than the bar carrying a mark of its own. -->
							{#if data.isOwner}
								<Tabs.Trigger value="suggested" class={TAB_TRIGGER_CLASS}
									>{PROFILE_TAB_LABELS.suggested}</Tabs.Trigger
								>
							{/if}
						</Tabs.List>

						<Tabs.Content value="overview">
							{#if hasNoGames}
								{@render noGames()}
							{:else}
								<OverviewTab {bundle} />
							{/if}
						</Tabs.Content>

						<Tabs.Content value="games">
							{#if hasNoGames}
								{@render noGames()}
							{:else if data.tab === "games"}
								<GamesTable
									userId={profile.user_id}
									initialGames={data.games}
									total={data.gamesTotal}
									pageSize={data.pageSize}
									q={data.q}
									nation={data.nation}
									result={data.result}
									date={data.date}
									sort={data.sort}
									{nationOptions}
								/>
							{/if}
						</Tabs.Content>

						{#if data.isTournamentParticipant}
							<Tabs.Content value="tournaments">
								<!-- Payload loads lazily with the tab (mirrors Videos), so it's
								     null until then. -->
								{#if data.tournamentRecord}
									<UserTournamentsTab record={data.tournamentRecord} />
								{/if}
							</Tabs.Content>
						{/if}

						{#if data.hasChannels}
							<Tabs.Content value="videos">
								<VideosTab videos={data.videos} isOwner={data.isOwner} />
							</Tabs.Content>
						{/if}

						{#if data.hasScreenshots}
							<Tabs.Content value="screenshots">
								<!-- Payload loads lazily with the tab (mirrors Videos), so
								     it's empty until then. -->
								<ScreenshotsTab bind:screenshots isOwner={data.isOwner} />
							</Tabs.Content>
						{/if}

						{#if data.hasGuides}
							<Tabs.Content value="guides">
								<!-- Payload loads lazily with the tab (mirrors Videos), so
								     both lists are empty until then. -->
								<GuidesTab
									isOwner={data.isOwner}
									myGuides={data.myGuides}
									guides={data.guides}
								/>
							</Tabs.Content>
						{/if}

						<Tabs.Content value="stats">
							{#if hasNoGames}
								{@render noGames()}
							{:else}
								<StatsView {bundle} {loadRecords} countLabel="Games" />
							{/if}
						</Tabs.Content>

						{#if data.hasAchievements}
							<Tabs.Content value="achievements">
								<!-- Payload loads lazily with the tab (mirrors Videos), so
								     it's empty until then. -->
								{#if hasNoGames}
									{@render noGames()}
								{:else if data.tab === "achievements"}
									<AchievementsTab achievements={data.achievements} />
								{/if}
							</Tabs.Content>
						{/if}

						{#if data.isOwner}
							<Tabs.Content value="suggested">
								<!-- Payload loads lazily with the tab (mirrors Videos and
								     Tournaments), so it's null until then. -->
								{#if data.suggestions}
									<SuggestedOpponentsTab
										suggestions={data.suggestions}
										openToMatches={page.data.user?.open_to_matches ?? true}
									/>
								{/if}
							</Tabs.Content>
						{/if}
					</div>
				</Tabs.Root>
			</PageLayout>
		</div>
	</main>
</div>

<style>
	/* Always reserve the scrollbar's gutter, so switching to a tab short enough
	   not to overflow — Suggested, at twelve cards — doesn't widen the content
	   and shove the scope selector sideways. Same fix, and scoped for the
	   same reason, as the tournament layout's .view-scroll. */
	.profile-scroll {
		scrollbar-gutter: stable;
	}
</style>
