<script lang="ts">
	// The header a game's views share — the analyst view (/games/[id]), the map
	// view (/games/[id]/map) and the screenshots view (/games/[id]/screenshots):
	// the title and its uploader line, the toggle between the views, the
	// actions, the save date and tournament badge, and the challenge and
	// reparse banners. Each page mounts its own; the visibility state the lock
	// binds to and the screenshot list the camera adds to both come from the
	// [id] layout (see visibility-context, screenshots-context).
	import { page } from "$app/state";
	import { resolve } from "$app/paths";
	import type {
		cloudApi,
		CollectionInfo,
		GameChallengeLink,
		GameTournamentLink,
	} from "$lib/api-cloud";
	import { isNewer } from "$lib/utils/semver";
	import { PARSER_VERSION } from "$lib/parser/types";
	import { formatDate } from "$lib/utils/formatting";
	import ProfileLink from "$lib/ProfileLink.svelte";
	import PlayerAvatar from "$lib/tournament/PlayerAvatar.svelte";
	import SegmentedNav from "$lib/ui/SegmentedNav.svelte";
	import {
		PAGE_TITLE_CLASS,
		PILL_CLASS,
		SUNKEN_TRAY_CLASS,
	} from "$lib/ui/classes";
	import ReparseButton from "$lib/ReparseButton.svelte";
	import GameActions from "$lib/GameActions.svelte";
	import { getGameScreenshots } from "./screenshots-context.svelte";
	import { getGameVisibility } from "./visibility-context.svelte";

	let {
		game,
		isOwner,
		collections,
		tournamentLink,
		challengeLink,
	}: {
		game: Awaited<ReturnType<typeof cloudApi.getGame>>;
		isOwner: boolean;
		collections?: CollectionInfo[];
		tournamentLink: GameTournamentLink | null;
		challengeLink: GameChallengeLink | null;
	} = $props();

	// Cloud game id from URL — distinct from the in-game `xml_game_id`
	// which is the GameId attribute on the save's <Root> element.
	const gameId = $derived(page.params.id ?? "");

	const visibility = getGameVisibility();
	const screenshots = getGameScreenshots();

	// The game's views, and which one is showing — read from the route id (as
	// the tournament view tabs do), so the toggle's pill marks the right view in
	// the SSR'd first paint rather than sliding into place on hydration.
	//
	// Screenshots is the third only once the game has one: it is a view of the
	// uploads, so an empty segment would offer an empty page. The route itself
	// stays reachable, and showing it is the second half of the condition —
	// a link to it on a game whose screenshots have since been deleted would
	// otherwise leave the toggle with no segment for the page it is on.
	const isScreenshotsView = $derived(
		page.route.id === "/games/[id]/screenshots",
	);
	const viewTabs = $derived([
		{ href: resolve("/games/[id]", { id: gameId }), label: "Analysis" },
		{ href: resolve("/games/[id]/map", { id: gameId }), label: "Map" },
		...(screenshots.list.length > 0 || isScreenshotsView
			? [
					{
						href: resolve("/games/[id]/screenshots", { id: gameId }),
						label: "Screenshots",
					},
				]
			: []),
	]);
	const activeViewIndex = $derived(
		isScreenshotsView
			? 2
			: page.route.id === "/games/[id]/map"
				? 1
				: page.route.id === "/games/[id]"
					? 0
					: -1,
	);

	// Effective game title, the header's title. The [id] layout's own
	// derivation, read off `page.data` the way the root layout reads that
	// load's `meta`. Other places show the same string, such as the
	// <head>/OG title and the screenshots view's lightbox heading, and one
	// derivation keeps them from drifting apart.
	const gameTitle = $derived(page.data.gameName as string);

	// Reparse banner: shown when the stored parser_version is older than the
	// current build's PARSER_VERSION. The blob carries parser_version through
	// from the gzipped JSON in R2, so this works without a separate API call.
	// Hidden from anonymous viewers (public games) and non-admin non-owner
	// signed-in viewers.
	const needsReparse = $derived(isNewer(PARSER_VERSION, game.parser_version));
	const isAdmin = $derived(page.data.user?.is_admin ?? false);
	// One target for every caller, built here and gated null so the banner
	// only shows when a reparse is actually actionable. The seat is the stored
	// `uploader_player_index` (null = observer), posted back verbatim — not a
	// nation, which names two seats in a mirror matchup. The label is the same
	// effective title the header shows.
	const reparse = $derived.by(() => {
		if (!needsReparse) return null;
		const target = {
			game_id: gameId,
			game_name: gameTitle,
			uploader_player_index: game.uploader_player_index ?? null,
		};
		if (isOwner) return { target, adminMode: false };
		// Site admins get the same banner on a *public* game they don't own,
		// wired to the admin path: the reparse posts on behalf of the original
		// owner, so the game keeps its owner and nation. Private games they
		// don't own return 403 from getGame, so they never reach this page.
		// `game.user_id` is always present on a loaded game but typed
		// optional, so a missing id drops the banner rather than building a
		// target the admin endpoint can't use.
		if (!isAdmin || game.user_id == null) return null;
		return { target: { ...target, user_id: game.user_id }, adminMode: true };
	});
</script>

<!-- Two rows: the title, with the uploader line under it, and the action
     cluster share the top one, and the view toggle sits centred on a row of
     its own beneath. The title has the full width of its row less the
     cluster, so a long game name doesn't wrap. (The tournament header keeps
     its toggle inline, in the centre column of a three-column grid —
     tournaments/[slug]/+layout.svelte.)

     The save date's column is two lines tall on every game, so the tournament
     badge under the date never makes the header taller. Beside the title the
     column is shorter than the title and uploader line. When the cluster
     wraps to a row of its own, the row is the same height for every game.
     The badge stays on one line and truncates where a phone's row is too
     narrow for it.

     GameSkeleton (src/routes/games/[id]/GameSkeleton.svelte) draws these two
     rows while a navigation to a game is pending. Update it when their layout
     changes. -->
<div class="mb-4 flex flex-col gap-2">
	<div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
		<div class="flex min-w-0 flex-col items-start gap-1">
			<h1 class={PAGE_TITLE_CLASS}>{gameTitle}</h1>
			<div class="flex max-w-full text-sm">
				<ProfileLink
					userId={game.user_id ?? null}
					slug={game.user_slug ?? null}
					class="inline-flex min-w-0 items-center gap-2 text-tan hover:text-orange"
				>
					<PlayerAvatar avatarUrl={game.user_avatar_url ?? null} size={20} />
					<span class="truncate">{game.user_display_name}</span>
				</ProfileLink>
			</div>
		</div>

		<div class="flex min-w-0 items-center gap-4">
			<!--
				currentCollectionId is omitted: with the sidebar gone we no
				longer load the games list here, so the "already in this
				collection" checkmark is unavailable. The move action still
				works; the Games-tab row menu shows the indicator instead.
			-->
			<GameActions
				{gameId}
				{isOwner}
				bind:isPublic={visibility.isPublic}
				{screenshots}
				{collections}
				displayName={game.display_name ?? null}
				gameName={game.game_details.game_name ?? null}
				players={game.player_roster}
				uploaderPlayerIndex={game.uploader_player_index ?? null}
			/>
			<div
				class="flex min-h-11 min-w-0 flex-col items-end justify-center gap-1"
			>
				<p class="whitespace-nowrap text-sm text-gray-200">
					{formatDate(game.game_details.save_date)}
				</p>
				{#if tournamentLink}
					<a
						href={resolve("/tournaments/[slug]", {
							slug: tournamentLink.tournament.slug,
						})}
						class="{PILL_CLASS} max-w-full truncate bg-amber-700/40 leading-4 text-tan transition-colors hover:text-orange"
					>
						{tournamentLink.tournament.name}
					</a>
				{/if}
			</div>
		</div>
	</div>

	<!-- SegmentedNav is a grid of equal columns, so on its own row it would
	     stretch the full width; the wrapper holds it to its labels and centres
	     it on the page's centre line, where the three-column grid had it. -->
	<div class="mx-auto w-fit">
		<SegmentedNav
			items={viewTabs}
			activeIndex={activeViewIndex}
			ariaLabel="Game views"
		/>
	</div>
</div>

{#if challengeLink}
	<div class="{SUNKEN_TRAY_CLASS} gap-3">
		<p class="rounded bg-surface px-2.5 py-1 text-xs text-tan">
			<a
				href={resolve("/challenges/[number]", {
					number: String(challengeLink.number),
				})}
				class="font-bold hover:text-orange"
			>
				Challenge #{challengeLink.number}: {challengeLink.title}
			</a>
			— scores T{challengeLink.score_turn} · rank #{challengeLink.rank}
		</p>
	</div>
{/if}

{#if reparse}
	<div class="{SUNKEN_TRAY_CLASS} gap-3">
		<p class="rounded bg-surface px-2.5 py-1 text-xs italic text-tan">
			This game was parsed with version {game.parser_version}. Reparse to use
			the latest version ({PARSER_VERSION}).
		</p>
		<ReparseButton target={reparse.target} adminMode={reparse.adminMode} />
	</div>
{/if}
