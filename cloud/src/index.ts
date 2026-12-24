// Per-Ankh Worker — the cloud API.
//
// Entry points (browser-first):
//   POST   /v1/auth/discord/start
//   POST   /v1/auth/discord/callback
//   GET    /v1/auth/me
//   POST   /v1/auth/logout
//
// Storage: R2 for blobs, D1 for indices/users, KV for sessions+OAuth state.
//
// Besides `fetch`, the Worker exports a `scheduled` handler whose jobs are
// dispatched by cron pattern (crons in wrangler.toml), such as the nightly
// events-retention sweep (policy in retention.ts) followed by the
// opponent-recommendation rebuild (ratings/rebuild.ts) and the guide image
// sweep (guides/sweep.ts), the public /stats
// bundle precompute, one pattern per slice, the hourly warm that rebuilds any
// missing unfaceted /stats bundle (both in stats/precompute.ts), and the
// tournaments' Discord posts (tournament/discord-posts.ts).

import {
	adoptTrustedFrontend,
	allowsSharedStorage,
	cloudCorsHeaders,
	jsonResponse,
	type TrustedFrontendEnv,
} from "./util";
import { instrumentD1, staleTolerantSession } from "./d1";
import type { QueryableD1 } from "./d1";
import {
	emitAccessLog,
	getLogContext,
	getRequestId,
	logError,
	logEvent,
	logWarn,
	runWithLogContext,
	setRoute,
} from "./log";
import {
	RETENTION_CRON,
	sweepEvents,
	sweepGuidePublishes,
	sweepAiUsage,
	sweepSecurityEvents,
} from "./retention";
import { emitSecurityEvent } from "./security-events";
import type { SecurityEventsEnv } from "./security-events";
import {
	handleDevLogin,
	handleDiscordCallback,
	handleDiscordStart,
	handleLogout,
	handleMe,
	handleSettings,
} from "./auth";
import type { AuthEnv } from "./auth";
import {
	handleGameDelete,
	handleGameDetail,
	handleAdminDownload,
	handleAdminListAllGames,
	handleAdminListOutOfDate,
	handleAdminReindex,
	handleAdminReparseUpload,
	handleGameDownload,
	handleGameList,
	handleGamesOutOfDate,
	handleGamePatch,
	handlePublicRecentGames,
	handleGameUpload,
} from "./games";
import type { GamesEnv } from "./games";
import { handleGameCard, handleGuideCard } from "./og-card/handler";
import { handleGameMapPicture } from "./map-picture/handler";
import { handleMomentumSummaryStatus } from "./momentum-summary/handler";
import { handleUserAchievements } from "./achievements";
import {
	handleChallengeDetail,
	handleChallengeList,
	handleChallengeMap,
	handleCreateChallenge,
	handleDeleteChallenge,
	handleGameChallengeLink,
	handlePatchChallenge,
} from "./challenges/handlers";
import {
	handleFeaturedScreenshots,
	handleGameScreenshots,
	handleScreenshotDelete,
	handleScreenshotUpload,
	handleUserScreenshots,
} from "./screenshots/handlers";
import { handleDevScreenshotImage } from "./screenshots/dev-images";
import {
	handleAdminListScreenshots,
	handleScreenshotModerate,
	handleScreenshotReport,
} from "./screenshots/moderation";
import type { ScreenshotsEnv } from "./screenshots/handlers";
import type { ScreenshotModerationEnv } from "./screenshots/moderation";
import {
	handleCreateGuide,
	handleDeleteGuide,
	handleExportGuide,
	handleGetOwnGuide,
	handleGuideImageUpload,
	handleHomeGuides,
	handleMyGuides,
	handlePublicGuide,
	handlePublishGuide,
	handleSaveGuide,
	handleUserGuides,
} from "./guides/handlers";
import type { GuidesEnv } from "./guides/handlers";
import {
	handleAdminListGuides,
	handleGuideModerate,
	handleGuideReport,
} from "./guides/moderation";
import type { GuideModerationEnv } from "./guides/moderation";
import { sweepGuideImages } from "./guides/sweep";
import { handleAcceptTerms } from "./terms";
import { handleCollectionCreate, handleCollectionsList } from "./collections";
import type { CollectionsEnv } from "./collections";
import { handleListOnlineIds, handleRemoveOnlineId } from "./online-ids";
import type { OnlineIdsEnv } from "./online-ids";
import { handleCspReport } from "./csp";
import {
	handleGameTournamentLink,
	handleTournamentBracket,
	handleTournamentDetail,
	handleTournamentGamesRecords,
	handleTournamentGamesStats,
	handleTournamentLatestGame,
	handleTournamentList,
	handleTournamentMatchDetail,
	handleTournamentMatches,
	handleTournamentPage,
	handleTournamentVideoArchive,
	handleTournamentRounds,
	handleTournamentStandings,
	handleTournamentStats,
	handleTournamentVideosFeed,
	handleUserTournaments,
} from "./tournament/public";
import type { TournamentPublicEnv } from "./tournament/public";
import { handleTournamentExport } from "./tournament/export";
import { handleGameBrowse } from "./games-browse";
import {
	handleCastMatchPart,
	handleDismissBanner,
	handleMyAdminTournaments,
	handleMyTournaments,
	handleTournamentSignup,
	handleTournamentWithdraw,
	handleUncastMatchPart,
} from "./tournament/player";
import {
	handleDeleteChampionPrediction,
	handleDeleteMatchPrediction,
	handleSetChampionPrediction,
	handleSetMatchPrediction,
	handleTournamentPredictions,
} from "./tournament/predictions";
import {
	handleGlobalRecords,
	handleGlobalStats,
	handleHomeSummary,
	handleUserRecords,
	handleUserStats,
	handlePlayerLeaderboard,
} from "./stats/handlers";
import type {
	GlobalStatsEnv,
	HomeSummaryEnv,
	PlayerLeaderboardEnv,
} from "./stats/handlers";
import {
	handleQuery,
	handleQueryAsk,
	handleQueryCatalog,
} from "./query/handlers";
import type { QueryAskEnv } from "./query/handlers";
import { handleDiscordInteraction } from "./discord/interactions";
import type { DiscordInteractionsEnv } from "./discord/interactions";
import {
	STATS_PRECOMPUTE_CRONS,
	STATS_WARM_CRON,
	precomputeGlobalSlice,
	warmGlobalSlices,
} from "./stats/precompute";
import { CURRENT_PARSER_VERSION } from "./schemas/game";
import {
	handlePublicUserSearch,
	handleReleaseSlug,
	handleSetSlug,
	handleUserBySlug,
	handleUserProfile,
	handleUserSearch,
} from "./users";
import {
	handleAddChannel,
	handleCreatorVideos,
	handleDeleteChannel,
	handleFeatureMyVideo,
	handleListMyChannels,
	handleListMyFeaturedVideos,
	handleUnfeatureMyVideo,
	handleUserVideos,
} from "./channels";
import type { ChannelsEnv } from "./channels";
import {
	handleFeatureVideo,
	handleListFeaturedVideos,
	handlePublicFeaturedVideos,
	handleUnfeatureVideo,
} from "./featured";
import type { FeaturedVideosEnv } from "./featured";
import type { TournamentPlayerEnv } from "./tournament/player";
import {
	handleAddRoundMatch,
	handleBulkCreateSlots,
	handleCreateTournament,
	handleDeleteSlot,
	handleDeleteTournament,
	handleGrantTournamentAdmin,
	handleListTournamentAdmins,
	handlePatchMatchMap,
	handlePatchMatchSchedule,
	handlePatchSlot,
	handlePatchTournament,
	handlePostToDiscord,
	handleRedrawMatchMap,
	handleReinstateSlot,
	handleReorderSlots,
	handleSwapSlots,
	handleRevokeTournamentAdmin,
	handleRetroEditMatch,
	handleStartTournament,
	handleTransitionChampionship,
	handleWithdrawSlot,
} from "./tournament/admin";
import type { TournamentAdminEnv } from "./tournament/admin";
import {
	DISCORD_DAILY_CRON,
	DISCORD_NEW_PARTS_CRON,
	runDailyPosts,
	runNewPartPosts,
} from "./tournament/discord-posts";
import { handleMyOpponents, handleRebuildRatings } from "./ratings/handlers";
import type { OpponentsEnv, RatingsAdminEnv } from "./ratings/handlers";
import { rebuildLogFields, rebuildRatings } from "./ratings/rebuild";
import { handleAdminHealth } from "./admin-health";
import type { AdminHealthEnv } from "./admin-health";

// The per-request env handlers receive. `SHARE_DB` is a `QueryableD1` because
// `routeEnv` may substitute a Sessions API handle for the raw binding, and
// `EVENTS_DB` is derived rather than bound. See d1.ts for the scheme.
interface Env
	extends
		AuthEnv,
		GamesEnv,
		CollectionsEnv,
		OnlineIdsEnv,
		TournamentPublicEnv,
		TournamentPlayerEnv,
		TournamentAdminEnv,
		ChannelsEnv,
		FeaturedVideosEnv,
		ScreenshotsEnv,
		ScreenshotModerationEnv,
		GuidesEnv,
		GuideModerationEnv,
		GlobalStatsEnv,
		QueryAskEnv,
		DiscordInteractionsEnv,
		HomeSummaryEnv,
		OpponentsEnv,
		PlayerLeaderboardEnv,
		RatingsAdminEnv,
		AdminHealthEnv,
		SecurityEventsEnv,
		TrustedFrontendEnv {
	SHARE_BUCKET: R2Bucket;
	SHARE_DB: QueryableD1;
	EVENTS_DB: D1Database;
	SESSIONS_KV: KVNamespace;
	ALLOWED_ORIGINS: string;
	DISCORD_CLIENT_ID: string;
	DISCORD_CLIENT_SECRET: string;
	SESSION_COOKIE_NAME: string;
}

// What wrangler.toml actually binds, as handed to `fetch` and `scheduled`:
// one real `D1Database`, no `EVENTS_DB`. `routeEnv` bridges this to `Env` and
// is the only place allowed to — deriving the two handles anywhere else would
// put a second, unreviewed replication policy in the codebase.
type RawBindings = Omit<Env, "SHARE_DB" | "EVENTS_DB"> & {
	SHARE_DB: D1Database;
};

// === Router ===
//
// Routes are declared as a typed table so the dispatch loop can:
//   (a) match by exact path or regex,
//   (b) set the route pattern (e.g. "GET /v1/games/:id") on the log
//       context for stable per-route grouping in the log sinks,
//   (c) keep route additions to a single self-describing edit.
//
// More-specific patterns (e.g. /v1/games/:id/download) MUST appear before
// more-generic ones (/v1/games/:id) — first match wins.

// A tournament identifier in a path segment: either the 21-char nanoid id or
// the URL slug. Every public per-tournament read accepts both, because each one
// loads the whole tournament row anyway — see loadTournamentForViewer
// (tournament/public.ts) for why that makes it free, and issue #292 for the
// load waterfall it removes from the frontend.
//
// One definition rather than the union spelled out ten times: the two
// alphabets overlap (an id may be all lowercase, a slug may be 21 characters),
// so a hand-copied arm that drifted would route some identifiers to a handler
// and 404 the rest. `tournamentPath` is what the table calls instead of
// writing a literal, and the capture group is the identifier the handler takes.
//
// Routes keyed on the id *alone* keep their own literal: the admin and
// participant mutations, plus `GET /v1/tournaments/:id/admins` and
// `/export`, which do not go through that shared read preamble. The Discord
// post route is the mutation that takes either form.
//
// Two idioms answer "one resource, two keys" in this table, and how many routes
// carry the identifier is what decides between them. A disambiguating segment —
// `GET /v1/users/by-slug/:slug` beside `GET /v1/users/:user_id`, two handlers
// over one shared projection (users.ts) — keeps the key spaces apart and needs
// no tie-break at all, which is right where the slug form is one route. A
// widened segment pays for the overlap twice instead, once in table order and
// once in SQL (`ORDER BY (tournament_id = ?) DESC`, tournament/data.ts), and is
// right here because the identifier appears on eleven routes, where a
// `by-slug/` twin of each would double them. Both are deliberate; the count is
// the rule.
const TOURNAMENT_REF = "(?:[A-Za-z0-9_-]{21}|[a-z0-9][a-z0-9-]{0,63})";

function tournamentPath(suffix: string): RegExp {
	return new RegExp(`^/v1/tournaments/(${TOURNAMENT_REF})${suffix}$`);
}

type RouteHandler = (
	request: Request,
	env: Env,
	match: RegExpMatchArray | null,
	ctx: ExecutionContext,
) => Promise<Response>;

interface RouteSpec {
	method: string;
	match: { kind: "path"; path: string } | { kind: "regex"; regex: RegExp };
	route: string;
	handler: RouteHandler;
	// Opt this route's `SHARE_DB` into D1 read replication. The session
	// anchors `first-primary` (see d1.ts), so its reads are as fresh as the
	// database was when the request arrived — the route serves replicas, not
	// stale data. Omitted — the default — keeps the route on the primary
	// exactly as before.
	//
	// Two things disqualify a route, and its handler's whole transitive call
	// graph has to clear both:
	//
	//   - It writes to D1. A write anchors the bookmark forward, so every
	//     later read in the request waits for a replica to catch up to it —
	//     the latency cost with none of the benefit.
	//   - It decides something on a *concurrent* request's write (a counter,
	//     a uniqueness probe, a CAS guard). Anchoring at request arrival
	//     can't see what landed mid-flight.
	//
	// The flag is route-level, so it cannot express "read-only for some
	// callers": if either branch disqualifies, the route doesn't qualify.
	// `events` queries are exempt from the audit — they run on EVENTS_DB, off
	// the session, which is what settles the counter case for every route.
	//
	// Adding one here also needs an entry in stale-tolerant-routes.test.ts.
	staleTolerant?: true;
	// This route's response may be stored in a cache **shared between
	// viewers**, and its handler builds its own `Cache-Control` saying so.
	// Omitted — the default — means the response is for its caller only, which
	// is what `jsonResponse` emits (`private, no-store`, util.ts) and what the
	// wrapper in `fetch` rewrites any other posture to.
	//
	// So the flag is what makes a handler's `public, …` directive *reachable*,
	// not a note that it has one: an unflagged route serving one is forced
	// private on the way out and logs `shared_cache_directive_forced`.
	//
	// The declaration matters because Workers Cache runs in front of the
	// Worker (`[cache]`, cloud/wrangler.toml): on a hit the handler does not
	// run, so nothing authorizes, rate-limits or audits, and the key holds the
	// path and query string but *not* the `Cookie` header our session rides
	// in. Flagging a route is therefore a claim that its body does not depend
	// on who asked — or that a `Vary` makes the dependence part of the key.
	//
	// Two things disqualify a route:
	//
	//   - The body differs by session. `GET /v1/users/:user_id/stats` picks
	//     `viewerScope` off the session and includes the owner's *private*
	//     games; the KV layer already keys on that scope for the same reason
	//     (stats/cache.ts), and a shared HTTP entry would reopen what it
	//     closes. `Vary: Cookie` is the exception that makes one safe —
	//     `GET /v1/games/:id` serves two bodies on one URL and names Cookie in
	//     its `Vary`, so the cookie-less (PII-stripped) variant is the only
	//     one a shared key can hold.
	//   - Its gate is on *what* the caller may see rather than on what they
	//     may spend. A hit answers an anonymous request from a signed-in
	//     visitor's response, so a 401 the handler would have returned never
	//     happens.
	//
	// Adding one here also needs an entry in shared-cache-routes.test.ts.
	sharedCache?: true;
}

const ROUTES: RouteSpec[] = [
	// Cloud rewrite: /v1/auth/*
	{
		method: "POST",
		match: { kind: "path", path: "/v1/auth/discord/start" },
		route: "POST /v1/auth/discord/start",
		handler: (r, e) => handleDiscordStart(r, e),
	},
	{
		method: "POST",
		match: { kind: "path", path: "/v1/auth/discord/callback" },
		route: "POST /v1/auth/discord/callback",
		handler: (r, e) => handleDiscordCallback(r, e),
	},
	{
		method: "GET",
		match: { kind: "path", path: "/v1/auth/me" },
		route: "GET /v1/auth/me",
		handler: (r, e) => handleMe(r, e),
	},
	{
		// Local-only login bypass; returns 404 in prod (gated in handleDevLogin
		// on DEV_LOGIN + non-HTTPS). GET so it works from the browser bar.
		method: "GET",
		match: { kind: "path", path: "/v1/auth/dev/login" },
		route: "GET /v1/auth/dev/login",
		handler: (r, e) => handleDevLogin(r, e),
	},
	{
		method: "POST",
		match: { kind: "path", path: "/v1/auth/settings" },
		route: "POST /v1/auth/settings",
		handler: (r, e) => handleSettings(r, e),
	},
	// Self-service video/stream channels (see cloud/src/channels.ts). Grouped
	// with /v1/auth/settings — both are session-scoped account writes.
	{
		method: "GET",
		match: { kind: "path", path: "/v1/auth/channels" },
		route: "GET /v1/auth/channels",
		handler: (r, e) => handleListMyChannels(r, e),
	},
	{
		method: "POST",
		match: { kind: "path", path: "/v1/auth/channels" },
		route: "POST /v1/auth/channels",
		handler: (r, e) => handleAddChannel(r, e),
	},
	{
		method: "DELETE",
		match: { kind: "regex", regex: /^\/v1\/auth\/channels\/([a-z]+)$/ },
		route: "DELETE /v1/auth/channels/:platform",
		handler: (r, e, m) => handleDeleteChannel(m![1], r, e),
	},
	// The signed-in user's own featured videos — their pick of their uploads,
	// pinned to the front of their profile's Videos tab (see
	// cloud/src/channels.ts). Session-scoped like the channels above, and the
	// user-scoped twin of /v1/admin/featured-videos; the public copy of the set
	// is served by GET /v1/users/:user_id/videos, which leads with it.
	{
		method: "GET",
		match: { kind: "path", path: "/v1/auth/featured-videos" },
		route: "GET /v1/auth/featured-videos",
		handler: (r, e) => handleListMyFeaturedVideos(r, e),
	},
	{
		// Passes ctx: the write validates the video against the user's own
		// channel feeds, so it reads through the same SWR cache the profile
		// read does and can refresh a stale entry in the background.
		method: "POST",
		match: { kind: "path", path: "/v1/auth/featured-videos" },
		route: "POST /v1/auth/featured-videos",
		handler: (r, e, _m, c) => handleFeatureMyVideo(r, e, c),
	},
	{
		// Platform + provider-native video id, bounded here so the id never
		// reaches the query as arbitrary path text (mirroring the admin form).
		method: "DELETE",
		match: {
			kind: "regex",
			regex: /^\/v1\/auth\/featured-videos\/([a-z]+)\/([A-Za-z0-9_-]{1,64})$/,
		},
		route: "DELETE /v1/auth/featured-videos/:platform/:video_id",
		handler: (r, e, m) => handleUnfeatureMyVideo(m![1], m![2], r, e),
	},
	{
		method: "POST",
		match: { kind: "path", path: "/v1/auth/logout" },
		route: "POST /v1/auth/logout",
		handler: (r, e) => handleLogout(r, e),
	},

	// Cloud rewrite: /v1/games/*
	{
		method: "POST",
		match: { kind: "path", path: "/v1/games" },
		route: "POST /v1/games",
		handler: (r, e, _m, c) => handleGameUpload(r, e, c),
	},
	{
		method: "GET",
		match: { kind: "path", path: "/v1/games" },
		route: "GET /v1/games",
		handler: (r, e) => handleGameList(r, e),
	},
	{
		method: "GET",
		match: { kind: "path", path: "/v1/games/browse" },
		route: "GET /v1/games/browse",
		handler: (r, e) => handleGameBrowse(r, e),
		// `?list=everyone` is the same body for every caller: `is_public = 1`
		// is its whole visibility rule. `yours` and `both` read the session
		// and answer `private, no-store`, so a shared entry can only ever hold
		// an everyone body. A hit skips the read budget, which is a gate on
		// what a caller may spend rather than on what they may see.
		sharedCache: true,
	},
	{
		method: "GET",
		match: { kind: "path", path: "/v1/games/public-recent" },
		route: "GET /v1/games/public-recent",
		handler: (r, e) => handlePublicRecentGames(r, e),
		// Three SHARE_DB queries, all SELECT: the game list, then the player
		// and series fan-outs it feeds. Both `events` touches — the anon_read
		// count and its audit insert — go through EVENTS_DB, so neither
		// anchors the session's bookmark.
		//
		// Unlike the two profile-stats routes further down it persists its
		// answer nowhere, so the 24h-KV-entry care that makes first-primary
		// load-bearing there does not arise here: the response is the only
		// thing a replica read reaches, and it already tells browsers
		// `max-age=300`. Replica lag is orders of magnitude inside what the
		// route itself accepts.
		staleTolerant: true,
		// Nothing here reads the session, so there is no viewer-dependent body
		// to leak — the PII stance is the same for every caller (display_name
		// and the in-game player_name, no online_ids). The clean case.
		sharedCache: true,
	},
	// The played-games leaderboard — what /players reads, all-time and per-season
	// windows alike. Anonymous, and on its own per-IP budget
	// (SEASON_VIEW_PER_HOUR): not a share of anon_read, whose /games/* traffic
	// is a different population, and not a share of the session-gated /stats
	// budget either.
	{
		method: "GET",
		match: { kind: "path", path: "/v1/stats/players" },
		route: "GET /v1/stats/players",
		handler: (r, e) => handlePlayerLeaderboard(r, e),
		// Anonymous and sessionless — the board named in the URL is the whole
		// input, and the window is a query parameter, so it is in the key.
		sharedCache: true,
	},
	{
		method: "GET",
		match: { kind: "path", path: "/v1/games/out-of-date" },
		route: "GET /v1/games/out-of-date",
		handler: (r, e) => handleGamesOutOfDate(r, e),
	},
	{
		method: "GET",
		match: {
			kind: "regex",
			regex: /^\/v1\/games\/([A-Za-z0-9_-]{21})\/download$/,
		},
		route: "GET /v1/games/:id/download",
		handler: (r, e, m) => handleGameDownload(m![1], r, e),
	},
	{
		method: "GET",
		match: { kind: "regex", regex: /^\/v1\/games\/([A-Za-z0-9_-]{21})$/ },
		route: "GET /v1/games/:id",
		// Passes ctx so the per-POP blob cache can fill in the background.
		handler: (r, e, m, c) => handleGameDetail(m![1], r, e, c),
		// The one route that serves two bodies on one URL — the owner's, and
		// the `stripOnlineIds` variant everyone else gets. Safe to share only
		// because it names Cookie in its `Vary` (games.ts), which puts the
		// distinction into the cache key, and answers the owner `private,
		// no-store` so that body is never stored at all.
		sharedCache: true,
	},
	{
		// The link-preview image. `?v=<updated_at>&c=<renderer version>`
		// versions it, and the cache keys on the pair, which is what lets the
		// response be stored for a day rather than re-rendered per fetch. The
		// handler renders only the canonical pair and redirects everything else
		// to it.
		method: "GET",
		match: {
			kind: "regex",
			regex: /^\/v1\/games\/([A-Za-z0-9_-]{21})\/card\.png$/,
		},
		route: "GET /v1/games/:id/card.png",
		handler: (r, e, m) => handleGameCard(m![1], r, e),
		// One SHARE_DB read for the game row, then the two fan-outs
		// assemblePublicGameCards issues — all SELECT. The read-budget count
		// and its audit insert go through EVENTS_DB, so neither anchors the
		// session's bookmark. The answer is persisted nowhere, and it is
		// already served from a day-long cache entry, so replica lag is
		// orders of magnitude inside what the route accepts.
		staleTolerant: true,
		// `is_public = 1` is the whole visibility rule and the handler reads
		// no session, so every caller gets the same bytes. A hit skips the
		// read budget, which is a gate on what a caller may spend rather than
		// on what they may see — and a crawler is exempt from it anyway.
		sharedCache: true,
	},
	{
		// A picture of the game's whole map, drawn on first request and stored.
		// Versioned by `?v=<updated_at>&r=<renderer version>` like card.png,
		// and redirected to the canonical pair the same way.
		method: "GET",
		match: {
			kind: "regex",
			regex: /^\/v1\/games\/([A-Za-z0-9_-]{21})\/map\.png$/,
		},
		route: "GET /v1/games/:id/map.png",
		handler: (r, e, m) => handleGameMapPicture(m![1], r, e),
		// `is_public = 1` is the whole visibility rule and the handler reads no
		// session, so every caller gets the same bytes. A hit skips the read
		// budget, which gates what a caller may spend, not what they may see.
		sharedCache: true,
	},
	{
		method: "GET",
		match: {
			kind: "regex",
			regex: /^\/v1\/games\/([A-Za-z0-9_-]{21})\/tournament-link$/,
		},
		route: "GET /v1/games/:id/tournament-link",
		handler: (r, e, m) => handleGameTournamentLink(m![1], r, e),
	},
	{
		method: "GET",
		match: {
			kind: "regex",
			regex: /^\/v1\/games\/([A-Za-z0-9_-]{21})\/challenge-link$/,
		},
		route: "GET /v1/games/:id/challenge-link",
		handler: (r, e, m) => handleGameChallengeLink(m![1], r, e),
	},
	{
		// Game detail's momentum chart (GameMomentum.svelte) polls this while a
		// momentum summary attempt may be running. Not staleTolerant: it is one
		// read, and the session's first read runs on the primary anyway. Not
		// sharedCache: the body depends on the session's visibility check.
		method: "GET",
		match: {
			kind: "regex",
			regex: /^\/v1\/games\/([A-Za-z0-9_-]{21})\/momentum-summary$/,
		},
		route: "GET /v1/games/:id/momentum-summary",
		handler: (r, e, m) => handleMomentumSummaryStatus(m![1], r, e),
	},
	{
		method: "PATCH",
		match: { kind: "regex", regex: /^\/v1\/games\/([A-Za-z0-9_-]{21})$/ },
		route: "PATCH /v1/games/:id",
		handler: (r, e, m, c) => handleGamePatch(m![1], r, e, c),
	},
	{
		method: "DELETE",
		match: { kind: "regex", regex: /^\/v1\/games\/([A-Za-z0-9_-]{21})$/ },
		route: "DELETE /v1/games/:id",
		handler: (r, e, m, c) => handleGameDelete(m![1], r, e, c),
	},

	// A screenshot of a public game, screened by Clef before anything is
	// stored (cloud/src/screenshots/). Nested under the game because the
	// game is what a screenshot belongs to and what its R2 prefix is keyed
	// by; the acceptance of the upload terms it requires is an account write,
	// over with the other /v1/users/me/* routes.
	{
		method: "GET",
		match: {
			kind: "regex",
			regex: /^\/v1\/games\/([A-Za-z0-9_-]{21})\/screenshots$/,
		},
		route: "GET /v1/games/:id/screenshots",
		handler: (r, e, m) => handleGameScreenshots(m![1], r, e),
	},
	{
		method: "POST",
		match: {
			kind: "regex",
			regex: /^\/v1\/games\/([A-Za-z0-9_-]{21})\/screenshots$/,
		},
		route: "POST /v1/games/:id/screenshots",
		handler: (r, e, m) => handleScreenshotUpload(m![1], r, e),
	},
	// The uploader's own removal. Permanent, and the remedy the
	// HAS_SCREENSHOTS refusal on PATCH /v1/games/:id names — so it is the
	// owner's route, not an admin one (the admin decisions are takedown /
	// approve / star).
	{
		method: "DELETE",
		match: {
			kind: "regex",
			regex:
				/^\/v1\/games\/([A-Za-z0-9_-]{21})\/screenshots\/([A-Za-z0-9_-]{21})$/,
		},
		route: "DELETE /v1/games/:id/screenshots/:screenshot_id",
		handler: (r, e, m) => handleScreenshotDelete(m![1], m![2], r, e),
	},
	// A viewer's report — moderation layer 2's entry point
	// (cloud/src/screenshots/moderation.ts). Nested under the game like the
	// upload and the delete above it, because the report is about a
	// screenshot and a screenshot belongs to a game. The admin end of the
	// same queue lives under /v1/admin/screenshots.
	{
		method: "POST",
		match: {
			kind: "regex",
			regex:
				/^\/v1\/games\/([A-Za-z0-9_-]{21})\/screenshots\/([A-Za-z0-9_-]{21})\/report$/,
		},
		route: "POST /v1/games/:id/screenshots/:screenshot_id/report",
		handler: (r, e, m) => handleScreenshotReport(m![1], m![2], r, e),
	},

	// User guides (cloud/src/guides/). The author's draft, autosave, publish,
	// delete, image upload and export, nested under the guide; two of the
	// three public reads, which are viewer-independent and shared-cacheable;
	// the link-preview image; and the viewer's report. The third public read,
	// one author's guides, sits with the profile reads under
	// /v1/users/:user_id. The admin end is under /v1/admin/guides.
	{
		method: "POST",
		match: { kind: "path", path: "/v1/guides" },
		route: "POST /v1/guides",
		handler: (r, e) => handleCreateGuide(r, e),
	},
	{
		method: "GET",
		match: { kind: "path", path: "/v1/guides" },
		route: "GET /v1/guides",
		handler: (r, e) => handleHomeGuides(r, e),
		// The home panel. Reads no session, so every caller gets one body.
		sharedCache: true,
	},
	{
		method: "GET",
		match: {
			kind: "regex",
			regex: /^\/v1\/guides\/by-slug\/([a-z0-9][a-z0-9-]{0,79})$/,
		},
		route: "GET /v1/guides/by-slug/:slug",
		handler: (r, e, m) => handlePublicGuide(m![1], r, e),
		// The guide page. A published guide is the same document for every
		// reader. The session is read only to answer the author uncached, and
		// `Vary: Cookie` keeps that answer out of the shared key.
		sharedCache: true,
	},
	{
		// The guide's link-preview image, the game card's route for a guide
		// (og-card/handler.ts): `?v=<published_at>&c=<renderer version>`, a
		// day-long entry, and a redirect for every other pair.
		method: "GET",
		match: {
			kind: "regex",
			regex: /^\/v1\/guides\/([A-Za-z0-9_-]{21})\/card\.png$/,
		},
		route: "GET /v1/guides/:id/card.png",
		handler: (r, e, m) => handleGuideCard(m![1], r, e),
		// Not staleTolerant, unlike the game card: its one SHARE_DB query
		// would be the session's first, which `first-primary` runs on the
		// primary anyway (d1.ts), so the flag would move nothing.
		//
		// Reads no session, and PUBLISHED_WHERE is the whole visibility rule,
		// so every caller gets the same bytes. A hit skips the read budget, as
		// on the game card.
		sharedCache: true,
	},
	{
		method: "GET",
		match: { kind: "regex", regex: /^\/v1\/guides\/([A-Za-z0-9_-]{21})$/ },
		route: "GET /v1/guides/:id",
		handler: (r, e, m) => handleGetOwnGuide(m![1], r, e),
	},
	{
		method: "PATCH",
		match: { kind: "regex", regex: /^\/v1\/guides\/([A-Za-z0-9_-]{21})$/ },
		route: "PATCH /v1/guides/:id",
		handler: (r, e, m) => handleSaveGuide(m![1], r, e),
	},
	{
		method: "DELETE",
		match: { kind: "regex", regex: /^\/v1\/guides\/([A-Za-z0-9_-]{21})$/ },
		route: "DELETE /v1/guides/:id",
		handler: (r, e, m) => handleDeleteGuide(m![1], r, e),
	},
	{
		method: "POST",
		match: {
			kind: "regex",
			regex: /^\/v1\/guides\/([A-Za-z0-9_-]{21})\/publish$/,
		},
		route: "POST /v1/guides/:id/publish",
		handler: (r, e, m) => handlePublishGuide(m![1], r, e),
	},
	{
		method: "POST",
		match: {
			kind: "regex",
			regex: /^\/v1\/guides\/([A-Za-z0-9_-]{21})\/images$/,
		},
		route: "POST /v1/guides/:id/images",
		handler: (r, e, m) => handleGuideImageUpload(m![1], r, e),
	},
	{
		method: "GET",
		match: {
			kind: "regex",
			regex: /^\/v1\/guides\/([A-Za-z0-9_-]{21})\/export$/,
		},
		route: "GET /v1/guides/:id/export",
		handler: (r, e, m) => handleExportGuide(m![1], r, e),
	},
	{
		method: "POST",
		match: {
			kind: "regex",
			regex: /^\/v1\/guides\/([A-Za-z0-9_-]{21})\/report$/,
		},
		route: "POST /v1/guides/:id/report",
		handler: (r, e, m) => handleGuideReport(m![1], r, e),
	},

	// Local-only image server. In production no Worker is in the image path at
	// all — the R2 custom domain and the zone's transformation layer serve the
	// objects — which means that path has no local implementation, because it
	// has no code. This route is what `SCREENSHOT_BASE_URL` points at under
	// `./per-ankh dev` so the galleries render from the dev bucket. Dark in
	// prod behind DEV_LOGIN + non-HTTPS, the handleDevLogin gate. Registered
	// beside the screenshot routes rather than with /v1/auth/dev/login because
	// it is screenshot machinery; see screenshots/dev-images.ts.
	{
		method: "GET",
		match: { kind: "regex", regex: /^\/v1\/dev\/images\/(.+)$/ },
		route: "GET /v1/dev/images/:key",
		handler: (r, e, m) => handleDevScreenshotImage(m![1], r, e),
	},

	// Site-admin: bulk reparse across all users. Gated by ADMIN_DISCORD_ID
	// secret inside each handler; failures return 404 to avoid leaking the
	// endpoints' existence. The reindex and reparse-upload POSTs also accept
	// ADMIN_CLI_TOKEN (siteAdminActor, cloud/src/admin.ts).
	{
		method: "GET",
		match: { kind: "path", path: "/v1/admin/games/out-of-date" },
		route: "GET /v1/admin/games/out-of-date",
		handler: (r, e) => handleAdminListOutOfDate(r, e),
	},
	{
		method: "GET",
		match: { kind: "path", path: "/v1/admin/games/all" },
		route: "GET /v1/admin/games/all",
		handler: (r, e) => handleAdminListAllGames(r, e),
	},
	{
		method: "POST",
		match: {
			kind: "regex",
			regex: /^\/v1\/admin\/games\/([A-Za-z0-9_-]{21})\/reindex$/,
		},
		route: "POST /v1/admin/games/:id/reindex",
		handler: (r, e, m, c) => handleAdminReindex(m![1], r, e, c),
	},
	{
		method: "GET",
		match: {
			kind: "regex",
			regex: /^\/v1\/admin\/games\/([A-Za-z0-9_-]{21})\/download$/,
		},
		route: "GET /v1/admin/games/:id/download",
		handler: (r, e, m) => handleAdminDownload(m![1], r, e),
	},
	{
		method: "POST",
		match: {
			kind: "regex",
			regex: /^\/v1\/admin\/games\/([A-Za-z0-9_-]{21})\/reparse-upload$/,
		},
		route: "POST /v1/admin/games/:user_id/reparse-upload",
		handler: (r, e, m, c) => handleAdminReparseUpload(m![1], r, e, c),
	},

	// Site-admin: the curated featured-video set (see cloud/src/featured.ts).
	// Same gate as the reparse endpoints above — 404 to everyone else.
	{
		method: "GET",
		match: { kind: "path", path: "/v1/admin/featured-videos" },
		route: "GET /v1/admin/featured-videos",
		handler: (r, e) => handleListFeaturedVideos(r, e),
	},
	{
		method: "POST",
		match: { kind: "path", path: "/v1/admin/featured-videos" },
		route: "POST /v1/admin/featured-videos",
		handler: (r, e) => handleFeatureVideo(r, e),
	},
	{
		// Platform + provider-native video id (YouTube's is 11 chars of the
		// same alphabet); bounded here so the id never reaches the query as
		// arbitrary path text.
		method: "DELETE",
		match: {
			kind: "regex",
			regex: /^\/v1\/admin\/featured-videos\/([a-z]+)\/([A-Za-z0-9_-]{1,64})$/,
		},
		route: "DELETE /v1/admin/featured-videos/:platform/:video_id",
		handler: (r, e, m) => handleUnfeatureVideo(m![1], m![2], r, e),
	},

	// Site-admin: the screenshot moderation queue (the classifier's uncertain
	// band plus what viewers have reported) and the decisions taken on it.
	// Same gate as the endpoints above — 404 to everyone else.
	{
		method: "GET",
		match: { kind: "path", path: "/v1/admin/screenshots" },
		route: "GET /v1/admin/screenshots",
		handler: (r, e) => handleAdminListScreenshots(r, e),
	},
	{
		// Not nested under the game: an admin reaches a screenshot from the
		// queue, which spans every game, and screenshot_id is a primary key.
		method: "POST",
		match: {
			kind: "regex",
			regex: /^\/v1\/admin\/screenshots\/([A-Za-z0-9_-]{21})\/moderate$/,
		},
		route: "POST /v1/admin/screenshots/:screenshot_id/moderate",
		handler: (r, e, m) => handleScreenshotModerate(m![1], r, e),
	},

	// Site-admin: the guide report queue and the decisions taken on it. Same
	// gate as the screenshot queue — 404 to everyone else.
	{
		method: "GET",
		match: { kind: "path", path: "/v1/admin/guides" },
		route: "GET /v1/admin/guides",
		handler: (r, e) => handleAdminListGuides(r, e),
	},
	{
		method: "POST",
		match: {
			kind: "regex",
			regex: /^\/v1\/admin\/guides\/([A-Za-z0-9_-]{21})\/moderate$/,
		},
		route: "POST /v1/admin/guides/:id/moderate",
		handler: (r, e, m) => handleGuideModerate(m![1], r, e),
	},

	// Site-admin: run the opponent-recommendation rebuild now instead of
	// waiting for tonight's cron. Same 404-to-everyone-else gate.
	{
		method: "POST",
		match: { kind: "path", path: "/v1/admin/ratings/rebuild" },
		route: "POST /v1/admin/ratings/rebuild",
		handler: (r, e) => handleRebuildRatings(r, e),
	},

	// Site-admin: the Health tab's 5xx and refused-download counts, and the
	// latest 5xx failures (admin-health.ts). Same 404-to-everyone-else gate.
	{
		method: "GET",
		match: { kind: "path", path: "/v1/admin/health" },
		route: "GET /v1/admin/health",
		handler: (r, e) => handleAdminHealth(r, e),
	},

	// Cloud rewrite: /v1/collections
	{
		method: "GET",
		match: { kind: "path", path: "/v1/collections" },
		route: "GET /v1/collections",
		handler: (r, e) => handleCollectionsList(r, e),
	},
	{
		method: "POST",
		match: { kind: "path", path: "/v1/collections" },
		route: "POST /v1/collections",
		handler: (r, e) => handleCollectionCreate(r, e),
	},

	// Cloud rewrite: /v1/users/me/online-ids
	{
		method: "GET",
		match: { kind: "path", path: "/v1/users/me/online-ids" },
		route: "GET /v1/users/me/online-ids",
		handler: (r, e) => handleListOnlineIds(r, e),
	},
	{
		method: "DELETE",
		match: { kind: "regex", regex: /^\/v1\/users\/me\/online-ids\/(.+)$/ },
		route: "DELETE /v1/users/me/online-ids/:id",
		handler: (r, e, m) => handleRemoveOnlineId(decodeURIComponent(m![1]), r, e),
	},

	// Set or release the caller's profile URL (/u/<slug>) — account
	// self-service, so it sits with the other /v1/users/me/* account routes
	// rather than with the public profile reads. One path, two methods: POST
	// claims or renames, DELETE releases. The handlers own the conflicts and
	// the rename cooldown.
	{
		method: "POST",
		match: { kind: "path", path: "/v1/users/me/slug" },
		route: "POST /v1/users/me/slug",
		handler: (r, e) => handleSetSlug(r, e),
	},
	{
		method: "DELETE",
		match: { kind: "path", path: "/v1/users/me/slug" },
		route: "DELETE /v1/users/me/slug",
		handler: (r, e) => handleReleaseSlug(r, e),
	},

	// The rules acceptance screenshot uploads and guide publishing require
	// (cloud/src/terms.ts). An agreement to a text rather than a preference,
	// so it is its own route and not a field on POST /v1/auth/settings.
	{
		method: "POST",
		match: { kind: "path", path: "/v1/users/me/terms" },
		route: "POST /v1/users/me/terms",
		handler: (r, e) => handleAcceptTerms(r, e),
	},
	// The signed-in author's guides, drafts included (guides/handlers.ts).
	{
		method: "GET",
		match: { kind: "path", path: "/v1/users/me/guides" },
		route: "GET /v1/users/me/guides",
		handler: (r, e) => handleMyGuides(r, e),
	},

	// CSP violation reports — unauthenticated; the browser POSTs here
	// directly when the page's CSP triggers. See cloud/src/csp.ts.
	{
		method: "POST",
		match: { kind: "path", path: "/v1/csp-report" },
		route: "POST /v1/csp-report",
		handler: (r) => handleCspReport(r),
	},

	// Cloud rewrite: /v1/tournaments/* — more-specific patterns first
	// Challenge maps (challenges/handlers.ts). Public reads; create/patch/
	// delete are creator-only; the map download is session-gated.
	{
		method: "GET",
		match: { kind: "path", path: "/v1/challenges" },
		route: "GET /v1/challenges",
		handler: (r, e) => handleChallengeList(r, e),
	},
	{
		method: "POST",
		match: { kind: "path", path: "/v1/challenges" },
		route: "POST /v1/challenges",
		handler: (r, e) => handleCreateChallenge(r, e),
	},
	{
		method: "GET",
		match: { kind: "regex", regex: /^\/v1\/challenges\/(\d{1,6})$/ },
		route: "GET /v1/challenges/:number",
		handler: (r, e, m) => handleChallengeDetail(m![1], r, e),
	},
	{
		method: "PATCH",
		match: { kind: "regex", regex: /^\/v1\/challenges\/(\d{1,6})$/ },
		route: "PATCH /v1/challenges/:number",
		handler: (r, e, m) => handlePatchChallenge(m![1], r, e),
	},
	{
		method: "DELETE",
		match: { kind: "regex", regex: /^\/v1\/challenges\/(\d{1,6})$/ },
		route: "DELETE /v1/challenges/:number",
		handler: (r, e, m) => handleDeleteChallenge(m![1], r, e),
	},
	{
		method: "GET",
		match: { kind: "regex", regex: /^\/v1\/challenges\/(\d{1,6})\/map$/ },
		route: "GET /v1/challenges/:number/map",
		handler: (r, e, m) => handleChallengeMap(m![1], r, e),
	},

	{
		method: "GET",
		match: { kind: "path", path: "/v1/tournaments" },
		route: "GET /v1/tournaments",
		handler: (r, e) => handleTournamentList(r, e),
	},
	{
		method: "POST",
		match: { kind: "path", path: "/v1/tournaments" },
		route: "POST /v1/tournaments",
		handler: (r, e) => handleCreateTournament(r, e),
	},
	// Everything a tournament page loads — detail, standings, bracket and the
	// match list — in one read, so a page load spends one `tournament_view`
	// slot and resolves the session and the tournament row once
	// (handleTournamentPage, tournament/public.ts).
	{
		method: "GET",
		match: {
			kind: "regex",
			regex: tournamentPath("/page"),
		},
		route: "GET /v1/tournaments/:id/page",
		handler: (r, e, m) => handleTournamentPage(m![1], r, e),
	},
	{
		method: "GET",
		match: {
			kind: "regex",
			regex: tournamentPath("/standings"),
		},
		route: "GET /v1/tournaments/:id/standings",
		handler: (r, e, m) => handleTournamentStandings(m![1], r, e),
	},
	{
		method: "GET",
		match: {
			kind: "regex",
			regex: tournamentPath("/bracket"),
		},
		route: "GET /v1/tournaments/:id/bracket",
		handler: (r, e, m) => handleTournamentBracket(m![1], r, e),
	},
	{
		method: "GET",
		match: {
			kind: "regex",
			regex: tournamentPath("/predictions"),
		},
		route: "GET /v1/tournaments/:id/predictions",
		handler: (r, e, m) => handleTournamentPredictions(m![1], r, e),
	},
	{
		method: "GET",
		match: {
			kind: "regex",
			regex: tournamentPath("/stats/games"),
		},
		route: "GET /v1/tournaments/:id/stats/games",
		handler: (r, e, m, c) => handleTournamentGamesStats(m![1], r, e, c),
	},
	// The record boards over the same games — its own read, spent when the
	// stats page's Records tab opens rather than on every render, because the
	// rows are ~60-70 KB gzipped that only that tab uses. Same preamble, same
	// gates and the same `tournament_view` budget as its bundle sibling above.
	{
		method: "GET",
		match: {
			kind: "regex",
			regex: tournamentPath("/stats/records"),
		},
		route: "GET /v1/tournaments/:id/stats/records",
		handler: (r, e, m, c) => handleTournamentGamesRecords(m![1], r, e, c),
	},
	{
		method: "GET",
		match: {
			kind: "regex",
			regex: tournamentPath("/stats"),
		},
		route: "GET /v1/tournaments/:id/stats",
		handler: (r, e, m) => handleTournamentStats(m![1], r, e),
	},
	{
		method: "GET",
		match: {
			kind: "regex",
			regex: tournamentPath("/rounds"),
		},
		route: "GET /v1/tournaments/:id/rounds",
		handler: (r, e, m) => handleTournamentRounds(m![1], r, e),
	},
	{
		method: "GET",
		match: {
			kind: "regex",
			regex: tournamentPath("/video-archive"),
		},
		route: "GET /v1/tournaments/:id/video-archive",
		// Passes ctx so the video cache can refresh in the background (SWR).
		handler: (r, e, m, c) => handleTournamentVideoArchive(m![1], r, e, c),
	},
	{
		method: "GET",
		match: {
			kind: "regex",
			regex: tournamentPath("/matches"),
		},
		route: "GET /v1/tournaments/:id/matches",
		handler: (r, e, m) => handleTournamentMatches(m![1], r, e),
	},
	{
		method: "GET",
		match: {
			kind: "regex",
			regex: tournamentPath("/latest-game"),
		},
		route: "GET /v1/tournaments/:id/latest-game",
		handler: (r, e, m) => handleTournamentLatestGame(m![1], r, e),
	},
	{
		method: "GET",
		match: {
			kind: "regex",
			regex: /^\/v1\/tournaments\/([A-Za-z0-9_-]{21})\/export$/,
		},
		route: "GET /v1/tournaments/:id/export",
		handler: (r, e, m) => handleTournamentExport(m![1], r, e),
	},
	{
		method: "GET",
		match: {
			kind: "regex",
			regex: tournamentPath("/matches/([A-Za-z0-9_-]{21})"),
		},
		route: "GET /v1/tournaments/:id/matches/:match_id",
		handler: (r, e, m) => handleTournamentMatchDetail(m![1], m![2], r, e),
	},
	// Player + admin mutations on matches (more specific than detail GET above)
	{
		method: "PATCH",
		match: {
			kind: "regex",
			regex:
				/^\/v1\/tournaments\/([A-Za-z0-9_-]{21})\/matches\/([A-Za-z0-9_-]{21})\/map$/,
		},
		route: "PATCH /v1/tournaments/:id/matches/:match_id/map",
		handler: (r, e, m) => handlePatchMatchMap(m![1], m![2], r, e),
	},
	{
		method: "POST",
		match: {
			kind: "regex",
			regex:
				/^\/v1\/tournaments\/([A-Za-z0-9_-]{21})\/matches\/([A-Za-z0-9_-]{21})\/map\/redraw$/,
		},
		route: "POST /v1/tournaments/:id/matches/:match_id/map/redraw",
		handler: (r, e, m) => handleRedrawMatchMap(m![1], m![2], r, e),
	},
	{
		method: "PATCH",
		match: {
			kind: "regex",
			regex:
				/^\/v1\/tournaments\/([A-Za-z0-9_-]{21})\/matches\/([A-Za-z0-9_-]{21})\/schedule$/,
		},
		route: "PATCH /v1/tournaments/:id/matches/:match_id/schedule",
		handler: (r, e, m) => handlePatchMatchSchedule(m![1], m![2], r, e),
	},
	{
		method: "POST",
		match: {
			kind: "regex",
			regex:
				/^\/v1\/tournaments\/([A-Za-z0-9_-]{21})\/matches\/([A-Za-z0-9_-]{21})\/parts\/([A-Za-z0-9_-]{1,40})\/casters\/me$/,
		},
		route:
			"POST /v1/tournaments/:id/matches/:match_id/parts/:part_id/casters/me",
		handler: (r, e, m) => handleCastMatchPart(m![1], m![2], m![3], r, e),
	},
	{
		method: "DELETE",
		match: {
			kind: "regex",
			regex:
				/^\/v1\/tournaments\/([A-Za-z0-9_-]{21})\/matches\/([A-Za-z0-9_-]{21})\/parts\/([A-Za-z0-9_-]{1,40})\/casters\/me$/,
		},
		route:
			"DELETE /v1/tournaments/:id/matches/:match_id/parts/:part_id/casters/me",
		handler: (r, e, m) => handleUncastMatchPart(m![1], m![2], m![3], r, e),
	},
	{
		method: "POST",
		match: {
			kind: "regex",
			regex:
				/^\/v1\/tournaments\/([A-Za-z0-9_-]{21})\/matches\/([A-Za-z0-9_-]{21})\/prediction$/,
		},
		route: "POST /v1/tournaments/:id/matches/:match_id/prediction",
		handler: (r, e, m) => handleSetMatchPrediction(m![1], m![2], r, e),
	},
	{
		method: "DELETE",
		match: {
			kind: "regex",
			regex:
				/^\/v1\/tournaments\/([A-Za-z0-9_-]{21})\/matches\/([A-Za-z0-9_-]{21})\/prediction$/,
		},
		route: "DELETE /v1/tournaments/:id/matches/:match_id/prediction",
		handler: (r, e, m) => handleDeleteMatchPrediction(m![1], m![2], r, e),
	},
	{
		method: "POST",
		match: {
			kind: "regex",
			regex: /^\/v1\/tournaments\/([A-Za-z0-9_-]{21})\/predictions\/champion$/,
		},
		route: "POST /v1/tournaments/:id/predictions/champion",
		handler: (r, e, m) => handleSetChampionPrediction(m![1], r, e),
	},
	{
		method: "DELETE",
		match: {
			kind: "regex",
			regex: /^\/v1\/tournaments\/([A-Za-z0-9_-]{21})\/predictions\/champion$/,
		},
		route: "DELETE /v1/tournaments/:id/predictions/champion",
		handler: (r, e, m) => handleDeleteChampionPrediction(m![1], r, e),
	},
	{
		method: "PATCH",
		match: {
			kind: "regex",
			regex:
				/^\/v1\/tournaments\/([A-Za-z0-9_-]{21})\/matches\/([A-Za-z0-9_-]{21})$/,
		},
		route: "PATCH /v1/tournaments/:id/matches/:match_id",
		handler: (r, e, m) => handleRetroEditMatch(m![1], m![2], r, e),
	},
	// Slots
	{
		method: "POST",
		match: {
			kind: "regex",
			regex: /^\/v1\/tournaments\/([A-Za-z0-9_-]{21})\/slots$/,
		},
		route: "POST /v1/tournaments/:id/slots",
		handler: (r, e, m) => handleBulkCreateSlots(m![1], r, e),
	},
	{
		method: "POST",
		match: {
			kind: "regex",
			regex: /^\/v1\/tournaments\/([A-Za-z0-9_-]{21})\/slots\/reorder$/,
		},
		route: "POST /v1/tournaments/:id/slots/reorder",
		handler: (r, e, m) => handleReorderSlots(m![1], r, e),
	},
	{
		method: "POST",
		match: {
			kind: "regex",
			regex: /^\/v1\/tournaments\/([A-Za-z0-9_-]{21})\/slots\/swap$/,
		},
		route: "POST /v1/tournaments/:id/slots/swap",
		handler: (r, e, m) => handleSwapSlots(m![1], r, e),
	},
	{
		method: "PATCH",
		match: {
			kind: "regex",
			regex:
				/^\/v1\/tournaments\/([A-Za-z0-9_-]{21})\/slots\/([A-Za-z0-9_-]{21})$/,
		},
		route: "PATCH /v1/tournaments/:id/slots/:slot_id",
		handler: (r, e, m) => handlePatchSlot(m![1], m![2], r, e),
	},
	{
		method: "DELETE",
		match: {
			kind: "regex",
			regex:
				/^\/v1\/tournaments\/([A-Za-z0-9_-]{21})\/slots\/([A-Za-z0-9_-]{21})$/,
		},
		route: "DELETE /v1/tournaments/:id/slots/:slot_id",
		handler: (r, e, m) => handleDeleteSlot(m![1], m![2], r, e),
	},
	{
		method: "POST",
		match: {
			kind: "regex",
			regex:
				/^\/v1\/tournaments\/([A-Za-z0-9_-]{21})\/slots\/([A-Za-z0-9_-]{21})\/withdraw$/,
		},
		route: "POST /v1/tournaments/:id/slots/:slot_id/withdraw",
		handler: (r, e, m) => handleWithdrawSlot(m![1], m![2], r, e),
	},
	{
		method: "DELETE",
		match: {
			kind: "regex",
			regex:
				/^\/v1\/tournaments\/([A-Za-z0-9_-]{21})\/slots\/([A-Za-z0-9_-]{21})\/withdraw$/,
		},
		route: "DELETE /v1/tournaments/:id/slots/:slot_id/withdraw",
		handler: (r, e, m) => handleReinstateSlot(m![1], m![2], r, e),
	},
	// Late pairing: add a match to an open Swiss round (admin). Completes
	// the withdraw -> substitute -> reinstate workflow with a catch-up game.
	{
		method: "POST",
		match: {
			kind: "regex",
			regex:
				/^\/v1\/tournaments\/([A-Za-z0-9_-]{21})\/rounds\/([A-Za-z0-9_-]{21})\/matches$/,
		},
		route: "POST /v1/tournaments/:id/rounds/:round_id/matches",
		handler: (r, e, m) => handleAddRoundMatch(m![1], m![2], r, e),
	},
	// Lifecycle — single admin gate (the second is /transition-championship).
	// Round 1 for both Swiss divisions is generated in this same call;
	// subsequent rounds auto-spawn when the prior one is fully reported,
	// and the tournament auto-completes on the championship final.
	{
		method: "POST",
		match: {
			kind: "regex",
			regex: /^\/v1\/tournaments\/([A-Za-z0-9_-]{21})\/start$/,
		},
		route: "POST /v1/tournaments/:id/start",
		handler: (r, e, m) => handleStartTournament(m![1], r, e),
	},
	{
		method: "POST",
		match: {
			kind: "regex",
			regex:
				/^\/v1\/tournaments\/([A-Za-z0-9_-]{21})\/transition-championship$/,
		},
		route: "POST /v1/tournaments/:id/transition-championship",
		handler: (r, e, m) => handleTransitionChampionship(m![1], r, e),
	},
	// Player self-service signup/withdraw.
	{
		method: "POST",
		match: {
			kind: "regex",
			regex: /^\/v1\/tournaments\/([A-Za-z0-9_-]{21})\/signup$/,
		},
		route: "POST /v1/tournaments/:id/signup",
		handler: (r, e, m) => handleTournamentSignup(m![1], r, e),
	},
	{
		method: "DELETE",
		match: {
			kind: "regex",
			regex: /^\/v1\/tournaments\/([A-Za-z0-9_-]{21})\/signup$/,
		},
		route: "DELETE /v1/tournaments/:id/signup",
		handler: (r, e, m) => handleTournamentWithdraw(m![1], r, e),
	},
	// Admin roster management. Creator + co-admins; the management endpoints
	// are gated by requireTournamentAdmin inside the handlers.
	{
		method: "GET",
		match: {
			kind: "regex",
			regex: /^\/v1\/tournaments\/([A-Za-z0-9_-]{21})\/admins$/,
		},
		route: "GET /v1/tournaments/:id/admins",
		handler: (r, e, m) => handleListTournamentAdmins(m![1], r, e),
	},
	{
		method: "POST",
		match: {
			kind: "regex",
			regex: /^\/v1\/tournaments\/([A-Za-z0-9_-]{21})\/admins$/,
		},
		route: "POST /v1/tournaments/:id/admins",
		handler: (r, e, m) => handleGrantTournamentAdmin(m![1], r, e),
	},
	{
		method: "DELETE",
		match: {
			kind: "regex",
			regex:
				/^\/v1\/tournaments\/([A-Za-z0-9_-]{21})\/admins\/([A-Za-z0-9_-]{21})$/,
		},
		route: "DELETE /v1/tournaments/:id/admins/:user_id",
		handler: (r, e, m) => handleRevokeTournamentAdmin(m![1], m![2], r, e),
	},
	{
		method: "POST",
		match: { kind: "regex", regex: tournamentPath("/discord-posts") },
		route: "POST /v1/tournaments/:slug/discord-posts",
		handler: (r, e, m) => handlePostToDiscord(m![1], r, e),
	},
	{
		method: "PATCH",
		match: {
			kind: "regex",
			regex: /^\/v1\/tournaments\/([A-Za-z0-9_-]{21})$/,
		},
		route: "PATCH /v1/tournaments/:id",
		handler: (r, e, m) => handlePatchTournament(m![1], r, e),
	},
	// Delete (cancel == delete). Creator or site admin only; completed
	// tournaments are CLI-only. Authz lives in the handler, not the route.
	{
		method: "DELETE",
		match: {
			kind: "regex",
			regex: /^\/v1\/tournaments\/([A-Za-z0-9_-]{21})$/,
		},
		route: "DELETE /v1/tournaments/:id",
		handler: (r, e, m) => handleDeleteTournament(m![1], r, e),
	},
	// Tournament detail. Takes the id or the slug, like every per-tournament
	// read above it: the handler loads the whole row either way, so the second
	// arm is a different WHERE and not an extra query (handleTournamentDetail,
	// tournament/public.ts). Keeping it on its own literal was the tenth copy of
	// the slug pattern, and the asymmetry — the one per-tournament read that
	// wouldn't take an id — was the only one left.
	//
	// `route` keeps the `:slug` spelling: it is the key the access log and
	// traces group on, which is also why the widened reads above kept `:id`.
	//
	// Still placed after every /tournaments/:id/... route. This pattern carries
	// no suffix, so it cannot swallow one of them, but table order is the
	// matching rule and specific-before-generic is the house rule.
	{
		method: "GET",
		match: { kind: "regex", regex: tournamentPath("") },
		route: "GET /v1/tournaments/:slug",
		handler: (r, e, m) => handleTournamentDetail(m![1], r, e),
	},

	// User search — autocomplete source for the slot-creation form.
	// Must come before any /v1/users/me/... regex routes so the exact-
	// path match wins.
	{
		method: "GET",
		match: { kind: "path", path: "/v1/users/search" },
		route: "GET /v1/users/search",
		handler: (r, e) => handleUserSearch(r, e),
	},
	// People search for the header dropdown — the public-facing sibling of
	// /search above (no discord_* in the response, scoped to users with
	// public activity). Same exact-path-before-nanoid-regex placement.
	{
		method: "GET",
		match: { kind: "path", path: "/v1/users/public-search" },
		route: "GET /v1/users/public-search",
		handler: (r, e) => handlePublicUserSearch(r, e),
	},
	// The same public profile as /v1/users/:user_id, resolved by the user's
	// slug — what /u/<slug> reads. The literal `by-slug/` segment
	// can't be swallowed by the nanoid regex below ("/" isn't in its class),
	// but specific-before-generic is the house rule. The pattern admits only
	// the stored lowercase shape, so a malformed slug 404s here rather than
	// reaching D1.
	{
		method: "GET",
		match: {
			kind: "regex",
			regex: /^\/v1\/users\/by-slug\/([a-z0-9][a-z0-9-]{1,28}[a-z0-9])$/,
		},
		route: "GET /v1/users/by-slug/:slug",
		handler: (r, e, m) => handleUserBySlug(m![1], r, e),
	},
	// Public user profile. Regex match — the 21-char constraint distinguishes
	// nanoid user_ids from the other /v1/users/{search,me,…} routes above.
	{
		method: "GET",
		match: { kind: "regex", regex: /^\/v1\/users\/([A-Za-z0-9_-]{21})$/ },
		route: "GET /v1/users/:user_id",
		handler: (r, e, m) => handleUserProfile(m![1], r, e),
	},
	// User-corpus aggregate stats — public, owner sees their own private
	// games included, visitor / anon sees public-only.
	{
		method: "GET",
		match: {
			kind: "regex",
			regex: /^\/v1\/users\/([A-Za-z0-9_-]{21})\/stats$/,
		},
		route: "GET /v1/users/:user_id/stats",
		handler: (r, e, m, c) => handleUserStats(m![1], r, e, c),
		// No D1 write anywhere in its call graph: stats/resolve.ts and
		// stats/aggregate.ts are SELECT-only and the bundle cache lives in KV
		// (stats/cache.ts), not D1. Every query site rides the one session:
		// resolveUserCorpus's sequential reads, then the loaders in a single
		// Promise.all.
		// The KV cache is a reason for care rather than comfort: a bundle is
		// stored for 24h, so whatever this route reads is served for a day,
		// which is why the session anchors first-primary.
		staleTolerant: true,
	},
	// The record boards over the same corpus — the profile's Records tab, which
	// fetches when it opens rather than riding the bundle every load. Same
	// handler preamble, same visibility rules, and on a miss the same one build
	// that fills both cache keys — so it is the same SELECT-only call graph and
	// carries the same flag.
	{
		method: "GET",
		match: {
			kind: "regex",
			regex: /^\/v1\/users\/([A-Za-z0-9_-]{21})\/stats\/records$/,
		},
		route: "GET /v1/users/:user_id/stats/records",
		handler: (r, e, m, c) => handleUserRecords(m![1], r, e, c),
		staleTolerant: true,
	},
	// The achievements the user earned across the same corpus — the profile
	// "Achievements" tab's lazy payload. Same visibility rules and ?scope= as
	// the stats bundle, read straight from player_achievements rather than
	// cached, since it is one grouped SELECT.
	{
		method: "GET",
		match: {
			kind: "regex",
			regex: /^\/v1\/users\/([A-Za-z0-9_-]{21})\/achievements$/,
		},
		route: "GET /v1/users/:user_id/achievements",
		handler: (r, e, m) => handleUserAchievements(m![1], r, e),
	},
	// Public recent videos merged across the user's linked channels — feeds
	// the profile "Videos" tab. Passes ctx so the cache can refresh in the
	// background (stale-while-revalidate).
	{
		method: "GET",
		match: {
			kind: "regex",
			regex: /^\/v1\/users\/([A-Za-z0-9_-]{21})\/videos$/,
		},
		route: "GET /v1/users/:user_id/videos",
		handler: (r, e, m, c) => handleUserVideos(m![1], r, e, c),
	},
	// Public screenshots across all of one user's games — the profile
	// "Screenshots" tab's lazy payload, the same role the videos read above
	// plays for its tab. The 21-char user_id can't collide with the
	// /v1/users/me/* path routes registered further down.
	{
		method: "GET",
		match: {
			kind: "regex",
			regex: /^\/v1\/users\/([A-Za-z0-9_-]{21})\/screenshots$/,
		},
		route: "GET /v1/users/:user_id/screenshots",
		handler: (r, e, m) => handleUserScreenshots(m![1], r, e),
	},
	// One author's published guides — the profile "Guides" tab's lazy payload
	// for a visitor (guides/handlers.ts). The author's own tab reads
	// /v1/users/me/guides, registered further down, which the 21-char user_id
	// can't collide with.
	{
		method: "GET",
		match: {
			kind: "regex",
			regex: /^\/v1\/users\/([A-Za-z0-9_-]{21})\/guides$/,
		},
		route: "GET /v1/users/:user_id/guides",
		handler: (r, e, m) => handleUserGuides(m![1], r, e),
		// Reads no session: a published guide list is the same for every
		// reader.
		sharedCache: true,
	},
	// Public tournament record for one player — enrollment + played/upcoming
	// matches + cast appearances, in one lazy fetch for the profile's
	// Tournaments tab. The 21-char user_id can't collide with the
	// /v1/users/me/tournaments path route registered further down.
	{
		method: "GET",
		match: {
			kind: "regex",
			regex: /^\/v1\/users\/([A-Za-z0-9_-]{21})\/tournaments$/,
		},
		route: "GET /v1/users/:user_id/tournaments",
		handler: (r, e, m) => handleUserTournaments(m![1], r, e),
	},
	// The chart bundle over the whole public corpus — what /stats reads.
	// Session-gated, and not because the payload is viewer-dependent: it isn't.
	// is_public = 1 is the whole visibility rule, so every signed-in caller
	// reads the same bytes. What the session gates is who may spend a
	// whole-corpus aggregation, and it is checked ahead of the budget so a
	// refused call spends none of it. ?slice= picks the roster composition,
	// ?nation= facets it. Its own per-IP budget (GLOBAL_STATS_VIEW_PER_HOUR),
	// not a share of anon_read. Passes ctx so a stale-served bundle can rebuild
	// in the background.
	{
		method: "GET",
		match: { kind: "path", path: "/v1/stats" },
		route: "GET /v1/stats",
		handler: (r, e, _m, c) => handleGlobalStats(r, e, c),
		// Byte-identical for every viewer, per the gate's own reasoning above:
		// the session is on who may spend an aggregation, not on what they get
		// to see. Note what sharing therefore means — a hit does not run the
		// handler, so an anonymous caller can be answered from a signed-in
		// one's response. That is the gate's purpose satisfied rather than
		// bypassed (a hit spends nothing), but it is the consequence to
		// re-read if the payload ever starts depending on the viewer.
		sharedCache: true,
	},
	// The record boards over the same selection. Everything above applies —
	// same gate, same `global_stats_view` budget, same ?slice= / ?nation=, same
	// serve-stale — because it is the same corpus answered from a second cache
	// key. Its own read so /stats pays for the rows when the Records tab opens
	// instead of on every page load.
	{
		method: "GET",
		match: { kind: "path", path: "/v1/stats/records" },
		route: "GET /v1/stats/records",
		handler: (r, e, _m, c) => handleGlobalRecords(r, e, c),
		// Same corpus, same gate, same consequence.
		sharedCache: true,
	},
	// The ad-hoc query surface (issue #272). The catalog is the vocabulary a
	// question may be composed from; /v1/query runs one. Two routes rather than
	// one payload because the builder needs the vocabulary before it can
	// compose anything, and the vocabulary changes only when this Worker is
	// deployed, a tournament's first match is reported or an account gains its
	// first seat (SEAT_OWNERS_SQL, online-ids.ts), where an answer changes
	// whenever a game is uploaded.
	//
	// The catalog is public and sessionless — the columns are constant data and
	// the rosters it reads from D1 are the same bytes for every caller — and on
	// the same per-IP budget a question spends (`AD_HOC_QUERY_PER_HOUR`),
	// because each roster is a scan: PLAYER_ROSTER_SQL, for example, reads the
	// seat-owner fragment, which scans every public seat.
	{
		method: "GET",
		match: { kind: "path", path: "/v1/query/catalog" },
		route: "GET /v1/query/catalog",
		handler: (r, e) => handleQueryCatalog(r, e),
		// Constant data serialized from a module, plus two rosters that are
		// viewer-independent by construction: TOURNAMENT_ROSTER_SQL covers only
		// tournaments with a played match and PLAYER_ROSTER_SQL only accounts a
		// seat in the public corpus resolves to, both subsets of what any
		// caller may see. There is no second body to serve.
		sharedCache: true,
	},
	// One composed question. Session-gated for the reason `/v1/stats` is — the
	// payload is viewer-independent (`is_public = 1` is the whole visibility
	// rule, and the catalog is the whole column allowlist), so what the session
	// gates is who may spend an ad-hoc aggregation — and checked ahead of this
	// surface's per-IP budget (`AD_HOC_QUERY_PER_HOUR`, shared with the catalog
	// above), which is not a share of `global_stats_view`: this is the endpoint
	// whose cost per request the caller chooses, so its ceiling has to move on
	// its own.
	{
		method: "GET",
		match: { kind: "path", path: "/v1/query" },
		route: "GET /v1/query",
		handler: (r, e) => handleQuery(r, e),
		// The selection is entirely in the query string, which *is* the cache
		// key, and `canonicalSelection` is what makes two spellings of one
		// question one entry. A hit answers without running the handler, so the
		// session gate stops being checked — accepted on the same terms
		// `/v1/stats` accepts it: the gate is on spending an aggregation, and a
		// hit spends none.
		sharedCache: true,
	},
	// A question in plain language, translated into a selection by a Workers AI
	// model (issue #380). Answers the canonical selection, which the client
	// navigates to and GET /v1/query above answers. Session-gated, behind a KV
	// off switch and the ask limits (questions per account per day, per IP and
	// global per hour, and a monthly budget; query/handlers.ts), none of them
	// shared with the builder's budget: refusing here stops asking and
	// leaves the builder working. Not shared-cacheable: a POST. A question
	// asked again the same day is answered from a KV cache in the handler
	// (query/ask-cache.ts), with no model call.
	{
		method: "POST",
		match: { kind: "path", path: "/v1/query/ask" },
		route: "POST /v1/query/ask",
		handler: (r, e) => handleQueryAsk(r, e),
	},
	// The Discord application's Interactions Endpoint (issue #520): Discord
	// posts each slash command here, signed with the application's key, and
	// the handler answers /per-ankh ask with the result Explore gives. No
	// session: the signature is the gate, and the asker's account is found by
	// Discord id. Active only when DISCORD_PUBLIC_KEY is set. Passes ctx, because
	// the model call, the query and the chart run after the deferred response.
	// Not shared-cacheable: a POST. No CORS headers: Discord calls it from its
	// servers.
	{
		method: "POST",
		match: { kind: "path", path: "/v1/discord/interactions" },
		route: "POST /v1/discord/interactions",
		handler: (r, e, _m, ctx) => handleDiscordInteraction(r, e, ctx),
	},
	// The home page's stats panels — the three bundle fields they draw, over the
	// unfaceted `duel` slice. Public where /v1/stats is session-gated, because
	// it can only *read* the precomputed entry: a miss answers
	// `{ summary: null }` and the page drops the region, so an anonymous caller
	// never gets to trigger a whole-corpus build. Its own per-IP budget
	// (HOME_SUMMARY_VIEW_PER_HOUR), not a share of the anon_read the same page
	// load already spends on the discovery feed.
	{
		method: "GET",
		match: { kind: "path", path: "/v1/home-summary" },
		route: "GET /v1/home-summary",
		handler: (r, e) => handleHomeSummary(r, e),
		// Public and sessionless, and it reads one precomputed KV entry over a
		// fixed slice — no parameters at all, so one body for everyone.
		sharedCache: true,
	},
	// Cross-creator home feed — newest uploads across all users' linked
	// channels, merged newest-first for the home page's "Latest from creators"
	// strip. One pre-assembled KV entry (SWR); passes ctx for background refresh.
	{
		method: "GET",
		match: { kind: "path", path: "/v1/creator-videos" },
		route: "GET /v1/creator-videos",
		handler: (r, e, _m, c) => handleCreatorVideos(r, e, c),
		// One pre-assembled feed, identical for every caller.
		sharedCache: true,
	},
	// The other half of that strip — newest uploads across every visible
	// tournament's admin-set playlist, merged newest-first. Per-playlist KV
	// entries (SWR), shared with each tournament's own Videos tab; passes ctx for
	// background refresh.
	{
		method: "GET",
		match: { kind: "path", path: "/v1/tournament-videos" },
		route: "GET /v1/tournament-videos",
		handler: (r, e, _m, c) => handleTournamentVideosFeed(r, e, c),
		// Which tournaments contribute is viewer-independent *by construction*
		// — anything past `setup`, plus `setup` with signups open — a choice
		// made because this response is shared-cacheable (buildTournamentFeed
		// in tournament/public.ts).
		sharedCache: true,
	},
	// The third home video feed — the site-admin featured set (see
	// cloud/src/featured.ts), newest first. Read straight from D1 rather than
	// KV: the set is a small curated table, not a platform fan-out. Public;
	// only the writes under /v1/admin/featured-videos are gated.
	{
		method: "GET",
		match: { kind: "path", path: "/v1/featured-videos" },
		route: "GET /v1/featured-videos",
		handler: (r, e) => handlePublicFeaturedVideos(r, e),
		// A small curated table read straight from D1 — public, sessionless
		// and outside every rate-limit budget, which is most of why it is also
		// the synthetic-check probe (docs/cloud-deploy-plan.md §6).
		sharedCache: true,
	},
	// The home page's curated screenshot strip — the admin-starred set, newest
	// star first (cloud/src/screenshots/handlers.ts). Public, and the one
	// screenshot read with no per-IP budget: it is viewer-independent, so unlike
	// the galleries it is shared-cacheable at the edge. Non-starred
	// screenshots never reach the home page; the star itself is one of the
	// decisions under /v1/admin/screenshots.
	{
		method: "GET",
		match: { kind: "path", path: "/v1/featured-screenshots" },
		route: "GET /v1/featured-screenshots",
		handler: (r, e) => handleFeaturedScreenshots(r, e),
		// Reads no session at all — one D1 query bound to a constant cap — so
		// there is only ever one body, the same one the three video feeds
		// above answer every visitor with.
		sharedCache: true,
	},
	// User-facing tournament endpoints
	{
		method: "GET",
		match: { kind: "path", path: "/v1/users/me/tournaments" },
		route: "GET /v1/users/me/tournaments",
		handler: (r, e) => handleMyTournaments(r, e),
	},
	{
		method: "GET",
		match: { kind: "path", path: "/v1/users/me/admin-tournaments" },
		route: "GET /v1/users/me/admin-tournaments",
		handler: (r, e) => handleMyAdminTournaments(r, e),
	},
	// The viewer's own suggested opponents. There is deliberately no
	// /v1/users/:user_id/opponents — a player sees only their own list, and
	// the route table is where that is enforced. The profile's Suggested tab
	// is gated on isOwner too, but this is the gate that matters.
	{
		method: "GET",
		match: { kind: "path", path: "/v1/users/me/opponents" },
		route: "GET /v1/users/me/opponents",
		handler: (r, e) => handleMyOpponents(r, e),
	},
	{
		method: "POST",
		match: {
			kind: "regex",
			regex:
				/^\/v1\/users\/me\/tournaments\/([A-Za-z0-9_-]{21})\/dismiss-banner$/,
		},
		route: "POST /v1/users/me/tournaments/:id/dismiss-banner",
		handler: (r, e, m) => handleDismissBanner(m![1], r, e),
	},
];

// The registered "METHOD /path" route keys, exported for the api-reference
// drift guard (cloud/src/routes-doc.test.ts): every key here must have a
// matching heading in docs/api-reference.md and vice-versa.
export const ROUTE_KEYS: readonly string[] = ROUTES.map((r) => r.route);

// The routes opted into replica reads, exported for the drift guard in
// cloud/src/stale-tolerant-routes.test.ts. Flagging a route is a decision
// about correctness, not a perf tweak, so it takes two edits: the flag here
// and the reviewed list there.
export const STALE_TOLERANT_ROUTE_KEYS: readonly string[] = ROUTES.filter(
	(r) => r.staleTolerant,
).map((r) => r.route);

// The routes whose responses may be stored in a cache shared between viewers,
// exported for the drift guard in cloud/src/shared-cache-routes.test.ts. Same
// two-edit shape as the flag above, and for the same reason: with Workers
// Cache in front of the Worker a shared entry is served without the handler
// running, so what a reviewer has to establish is that the body does not
// depend on who asked.
export const SHARED_CACHE_ROUTE_KEYS: readonly string[] = ROUTES.filter(
	(r) => r.sharedCache,
).map((r) => r.route);

// The same set, by the route key the log context carries, for the enforcement
// in `fetch` below. Membership is what makes a shared directive *reachable*;
// everything else is rewritten private on the way out.
const SHARED_CACHE_ROUTES = new Set(SHARED_CACHE_ROUTE_KEYS);

// Derive the per-request env from the raw bindings: split the events handle
// off, and give `staleTolerant` routes a Sessions API handle for everything
// else. One session per request — sharing one across requests would let
// bookmarks accumulate globally and defeat the point.
//
// Both handles are then wrapped for timing (instrumentD1, d1.ts), which is
// what puts d1_ms / d1_queries / d1_wall_ms on the access log for every query
// a handler issues through SHARE_DB or EVENTS_DB. SECURITY_DB is deliberately
// outside it — see the coverage note in d1.ts. Wrapping each *final* handle
// rather than the raw binding keeps `withSession()` a call on the binding
// itself, and keeps the events subset attributable — the two handles are the
// same database, so the handle is the only thing that distinguishes an events
// query from a share query.
function routeEnv(env: RawBindings, spec: RouteSpec): Env {
	return {
		...env,
		EVENTS_DB: instrumentD1(env.SHARE_DB, "events"),
		SHARE_DB: instrumentD1(
			spec.staleTolerant ? staleTolerantSession(env.SHARE_DB) : env.SHARE_DB,
			"share",
		),
	};
}

// Absence is a property of the isolate, not the request, so warn once rather
// than on every dispatch — a per-request line would double log volume and burn
// export events for one fact. Isolates churn often enough that "once each" is
// still plainly visible in the sinks. Warned at all because silence is the
// failure mode: tracing that quietly stopped reads exactly like tracing that
// works until someone queries for spans that were never sent.
//
// A startActiveSpan that throws is an isolate-level fact for the same reason,
// so it gets its own latch rather than an error line per request. Separate
// latches, not one shared: the two are distinguishable causes with different
// fixes (a compatibility_date bump vs. whatever the throw says), and a shared
// one would let the first swallow the second.
let tracingUnavailableWarned = false;
let tracingFailedWarned = false;

function warnTracingUnavailable(): void {
	if (tracingUnavailableWarned) return;
	tracingUnavailableWarned = true;
	logWarn("tracing_unavailable", {
		detail:
			"ctx.tracing absent or without startActiveSpan — serving untraced, spans will not be sent",
	});
}

function warnTracingFailed(err: unknown): void {
	if (tracingFailedWarned) return;
	tracingFailedWarned = true;
	logError("tracing_start_failed", err, {
		detail:
			"startActiveSpan threw before the handler ran — serving untraced, spans will not be sent",
	});
}

// The first entry in ROUTES that accepts this method + path, with the capture
// array its handler takes. Table order is the matching rule — see the
// more-specific-first note on the table — so this walks it in order and
// returns on the first hit, exactly as the dispatch loop it was lifted out of
// did. Separate from dispatch so the ordering can be asserted from a test
// (routes-match.test.ts) rather than only from reading the table.
function matchRoute(
	method: string,
	pathname: string,
): { spec: RouteSpec; match: RegExpMatchArray | null } | null {
	for (const r of ROUTES) {
		if (r.method !== method) continue;
		// `null` for path routes is the handler's match argument, not a
		// sentinel — path routes have no capture groups to pass.
		let m: RegExpMatchArray | null = null;
		if (r.match.kind === "path") {
			if (r.match.path !== pathname) continue;
		} else {
			m = pathname.match(r.match.regex);
			if (!m) continue;
		}
		return { spec: r, match: m };
	}
	return null;
}

// The route key a request would dispatch to, or null for a 404. Exported for
// the routing drift guard (cloud/src/routes-match.test.ts), which is what pins
// the id-or-slug patterns above against the id-only ones they sit beside.
export function matchRouteKey(method: string, pathname: string): string | null {
	return matchRoute(method, pathname)?.spec.route ?? null;
}

function dispatch(
	request: Request,
	env: RawBindings,
	ctx: ExecutionContext,
): Promise<Response> {
	const url = new URL(request.url);
	const hit = matchRoute(request.method, url.pathname);
	if (!hit) {
		// 404 — echo the request Origin so error responses still allow the
		// caller that asked. Through jsonResponse rather than hand-built: it is
		// the same body and headers, and it is what carries the `private,
		// no-store` default (util.ts) onto a response no route owns.
		const cors = cloudCorsHeaders(env, request);
		return Promise.resolve(jsonResponse({ error: "Not found" }, 404, cors));
	}
	const { spec: r, match: m } = hit;
	setRoute(r.route);
	// The same normalized route the access line carries, attached to a
	// span. Tracing needs its own copy because nothing the platform emits
	// can stand in: root spans carry url.path, whose cardinality is
	// unbounded (one cell per game id), and there is no http.route
	// attribute. setAttribute only works on spans we create, so wrapping
	// the handler is the only place to put it.
	//
	// Every D1 and R2 span the handler produces nests under this one, and
	// cloudflare.colo is a resource attribute present on all spans — so
	// "p95 by route × colo", the issue #150 question, is a query over
	// this span alone rather than a join back to the access line.
	//
	// startActiveSpan + an explicit end(), not enterSpan. The callback
	// returns a *pending* promise, and the two differ in exactly that case:
	// enterSpan is free to close the span when the callback returns rather
	// than when its promise settles, which would leave a ~0ms span with
	// nothing nested under it — losing both halves of the goal above, and
	// silently, since the route attribute would still be correct. This form
	// is right under either semantics. `.finally()` is total because every
	// entry in ROUTES returns Promise<Response>.
	//
	// Guarded on the method, not just the object, because two different
	// things can be missing. `tracing` is runtime-provided and declared
	// non-optional, but `createExecutionContext()` in
	// @cloudflare/vitest-pool-workers hands back a context without it, and a
	// deployed runtime behind local workerd would have the same shape.
	// startActiveSpan is separately newer than our compatibility_date
	// (2024-12-01, see wrangler.toml) — nothing in this workerd build gates
	// it per-method and enterSpan works at that date, so it is expected to
	// be there, but "expected" is not "checked against the deployed
	// runtime". Either absence unguarded throws for *every* request and the
	// envelope's safety net turns that into a 500 across the whole API —
	// tracing is a measurement, so it must never be able to take the app
	// down. Serving untraced is the right failure, and the warn is what
	// makes it visible instead of silent.
	const tracing: Tracing | undefined = ctx.tracing;
	if (!tracing || typeof tracing.startActiveSpan !== "function") {
		warnTracingUnavailable();
		return r.handler(request, routeEnv(env, r), m, ctx);
	}
	// The check above proves the method is *there*, not that calling it
	// works. Tracing is a beta API and its enablement lives outside this
	// repo, so a throw out of a function that is plainly present is a
	// distinct failure from an absent one — and an unguarded one costs the
	// whole API for exactly the reason the check exists to prevent. Same
	// guard, same fallback: serve untraced.
	//
	// `entered` is what makes that fallback safe to take. Re-running the
	// handler is only correct if it never ran, and the callback is where it
	// runs, so a throw from inside the callback rethrows instead — which is
	// precisely the pre-tracing behaviour (up to the envelope, 500). Set
	// after setAttribute so a throw from *that* is still recoverable, and
	// before the handler call so no synchronous throw out of a handler can
	// re-enter it. Handlers are all `async` and so can't throw
	// synchronously today; a POST run twice is a much worse failure than an
	// untraced one, and this doesn't depend on that staying true.
	let entered = false;
	try {
		return tracing.startActiveSpan(r.route, (span) => {
			span.setAttribute("route", r.route);
			entered = true;
			return r
				.handler(request, routeEnv(env, r), m, ctx)
				.finally(() => span.end());
		});
	} catch (err) {
		if (entered) throw err;
		warnTracingFailed(err);
		return r.handler(request, routeEnv(env, r), m, ctx);
	}
}

export default {
	async fetch(
		request: Request,
		env: RawBindings,
		ctx: ExecutionContext,
	): Promise<Response> {
		return runWithLogContext(request, async () => {
			// Settle who the caller is before anything reads the request: on an
			// SSR subrequest that proves it came from our frontend Worker, this
			// swaps in the visitor's address so every per-IP counter
			// downstream is keyed on a person rather than on Cloudflare's SSR
			// egress. See util.ts.
			//
			// Inside the log context, because the one line this can emit
			// (`ssr_forward_rejected`) is what an operator greps during a
			// botched key rotation, and outside the context it carries no
			// request_id or path to join it to anything. The context itself is
			// still built from the inbound request — `cf` (colo) lives on that
			// object and doesn't survive the rewrite.
			const req = adoptTrustedFrontend(request, env);
			const url = new URL(request.url);
			let response: Response;

			try {
				if (request.method === "OPTIONS") {
					const headers = cloudCorsHeaders(env, request);
					response = new Response(null, { status: 204, headers });
				} else {
					response = await dispatch(req, env, ctx);
				}
			} catch (err) {
				// Top-level safety net. Any uncaught throw becomes a 500 with
				// the request_id in the body so the caller can include it in
				// a bug report. Error class is captured for the access log.
				logError("unhandled_handler_error", err);
				const requestId = getRequestId();
				const cors = cloudCorsHeaders(env, request);
				// Also through jsonResponse, and here the default it carries is
				// load-bearing rather than tidy: this body names one request's id,
				// so it is the one response on the API that must never be replayed
				// to a second caller.
				response = jsonResponse(
					{ error: "Internal server error", request_id: requestId },
					500,
					cors,
				);
			}

			// Re-wrap so headers are mutable even when the handler returned a
			// Response with frozen headers (e.g. R2 streams).
			response = new Response(response.body, response);

			// Apply the cache posture the ROUTES table declares, rather than
			// trusting each handler to have built it.
			//
			// `jsonResponse` carries the `private, no-store` default (util.ts),
			// but a handler that builds its own Response inherits nothing from
			// it — which is how the tournament CSV export came to carry no
			// directive at all, found by reading the GET surface rather than by
			// the guard that exists for exactly this. The matched route is
			// already on the log context, so here the invariant can be
			// *applied* instead of audited: a response a shared cache would
			// store, on a route no reviewer flagged `sharedCache`, is rewritten
			// before it leaves. That covers the silent hand-built case, every
			// spelling of a storable directive, and the `cors` argument, which
			// no regex over source literals can.
			//
			// Not narrowed to GET. A shared cache only stores GET today, but
			// which methods are storable under which directives is a second
			// rule to get right, and `private, no-store` is true of every
			// response that did not ask to be shared.
			//
			// It does reach one response a client reuses: the OPTIONS
			// preflight above, hand-built and so carrying no directive before
			// this. Its reuse is unchanged — the CORS-preflight cache is a
			// store of its own rather than the HTTP cache, keyed on
			// origin/URL/method/header name/credentials and expiring on
			// `Access-Control-Max-Age` alone (86400 in cloudCorsHeaders,
			// util.ts; browsers cap it lower). Nothing in populating, matching
			// or clearing it reads `Cache-Control` — Fetch § CORS-preflight
			// cache.
			const route = getLogContext()?.route;
			const declared = route != null && SHARED_CACHE_ROUTES.has(route);
			const built = response.headers.get("Cache-Control");
			let shareable = allowsSharedStorage(built);
			if (!declared && shareable) {
				// A directive that was *present* and storable is drift worth a
				// line: a handler asked for a hit rate it is not getting, and
				// the fix is a flag plus a reviewed entry, not a retry. The
				// absent case is the ordinary one — every hand-built 204 — and
				// says nothing. `route` by hand because the event envelope
				// carries request_id and user_id but not the matched route
				// (log.ts), and the route is the whole content of this line.
				if (built !== null) {
					logWarn("shared_cache_directive_forced", {
						route,
						directive: built,
					});
				}
				response.headers.set("Cache-Control", "private, no-store");
				shareable = false;
			}

			// Surface request_id to the client — on every response that belongs
			// to one caller, and only those. A stored entry outlives the
			// request that filled it, so on a shareable response this header
			// would hand every later caller, for the whole `s-maxage`, an id
			// that is someone else's; and since a hit runs no Worker and emits
			// no access line, it resolves to no log entry of theirs either.
			// That is the one flow the header exists for (a bug report naming
			// an id an operator can grep), so omitting it beats serving a
			// replayed one. Documented in docs/api-reference.md.
			if (!shareable) {
				response.headers.set("X-Request-Id", getRequestId() ?? "");
			}
			emitAccessLog(response);
			// Skiff security-event tee (issue #71). Reads the same log context,
			// writes to the dedicated SECURITY_DB via ctx.waitUntil. Fully
			// wrapped — runs on the safety-net 500 path too, and can never alter
			// or fail the response above.
			emitSecurityEvent(req, response, env, ctx);
			return response;
		});
	},

	// Not a dispatch path, so it never goes through `routeEnv`, and every job
	// runs on the primary binding. That is automatic for the sweep and the
	// ratings rebuild, which write, and deliberate for the read-only stats
	// jobs: `routeEnv` is the only place allowed to derive a replica handle
	// (d1.ts), and a cron with no client waiting on it has no latency budget
	// worth a second replication policy for.
	async scheduled(
		controller: ScheduledController,
		env: RawBindings,
		_ctx: ExecutionContext,
	): Promise<void> {
		// No runWithLogContext: log.ts is safe without a request context
		// (request_id logs as null, which is accurate for a cron run).
		//
		// Every job is matched by exact pattern and there is no fallback: an
		// unrecognized cron logs and does nothing. A fall-through to the sweep
		// would be the one shape that can't be allowed — staging declares the
		// stats patterns and not the sweep's, so any drift between what is
		// matched here and wrangler.toml would start deleting staging's events,
		// which is exactly what keeping it off the cron protects.
		const slice = STATS_PRECOMPUTE_CRONS[controller.cron];
		if (slice !== undefined) {
			logEvent("info", "stats_precompute_started", {
				cron: controller.cron,
				slice,
			});
			try {
				const result = await precomputeGlobalSlice(
					env,
					slice,
					CURRENT_PARSER_VERSION,
				);
				logEvent("info", "stats_precompute_completed", {
					slice,
					selections: result.selections,
					games: result.games,
				});
			} catch (err) {
				// Rethrown for the same reason the sweep's is: nothing awaits a
				// cron, so the dashboard's run history is the only signal.
				logError("stats_precompute_failed", err, { slice });
				throw err;
			}
			return;
		}

		// The hourly warm, which covers all four unfaceted slices in one run and
		// so has no row in the table above — see STATS_WARM_CRON for why it is a
		// constant rather than a second table or a sentinel.
		if (controller.cron === STATS_WARM_CRON) {
			logEvent("info", "stats_warm_started", { cron: controller.cron });
			try {
				const result = await warmGlobalSlices(env, CURRENT_PARSER_VERSION);
				logEvent("info", "stats_warm_completed", {
					checked: result.checked,
					// Empty on an ordinary pass; all four on the first run after a
					// deploy that moved either version segment.
					built: result.built,
				});
			} catch (err) {
				// Rethrown for the same reason the other two are: nothing awaits a
				// cron, so the dashboard's run history is the only signal.
				logError("stats_warm_failed", err);
				throw err;
			}
			return;
		}

		if (controller.cron === DISCORD_DAILY_CRON) {
			try {
				const result = await runDailyPosts(env, controller.scheduledTime);
				logEvent("info", "discord_daily_posts_completed", { ...result });
			} catch (err) {
				logError("discord_daily_posts_failed", err);
				throw err;
			}
			return;
		}

		if (controller.cron === DISCORD_NEW_PARTS_CRON) {
			try {
				const result = await runNewPartPosts(env, controller.scheduledTime);
				logEvent("info", "discord_new_part_posts_completed", { ...result });
			} catch (err) {
				logError("discord_new_part_posts_failed", err);
				throw err;
			}
			return;
		}

		if (controller.cron !== RETENTION_CRON) {
			logWarn("cron_unrecognized", { cron: controller.cron });
			return;
		}

		logEvent("info", "retention_sweep_started", { cron: controller.cron });
		try {
			const result = await sweepEvents(env.SHARE_DB);
			// Safety-floor age-out for the Skiff drain table (separate DB).
			const securityDeleted = await sweepSecurityEvents(env.SECURITY_DB);
			const aiUsageDeleted = await sweepAiUsage(env.SHARE_DB);
			const guidePublishesDeleted = await sweepGuidePublishes(env.SHARE_DB);
			logEvent("info", "retention_sweep_completed", {
				deleted: result.deleted,
				unknown_types: result.unknownTypes,
				security_events_deleted: securityDeleted,
				ai_usage_deleted: aiUsageDeleted,
				guide_publishes_deleted: guidePublishesDeleted,
			});
		} catch (err) {
			logError("retention_sweep_failed", err);
			// Rethrow so the run records as failed in the Workers dashboard's
			// cron history — there's no client awaiting a response, and a
			// swallowed error would leave no signal beyond the log line.
			throw err;
		}

		// Rebuild the ratings and the suggested-opponent lists. Sequential
		// rather than parallel with the sweep above: both touch SHARE_DB, and a
		// nightly job has no deadline worth the contention. Its failure is
		// logged and rethrown for the same reason the sweep's is — but only
		// after the sweep has run, so a bad rating rebuild can never cost the
		// site its retention pass.
		logEvent("info", "ratings_rebuild_started", { cron: controller.cron });
		try {
			const result = await rebuildRatings(env.SHARE_DB);
			logEvent("info", "ratings_rebuild_completed", {
				trigger: "cron",
				...rebuildLogFields(result),
			});
		} catch (err) {
			logError("ratings_rebuild_failed", err);
			throw err;
		}

		// Delete guide images no document references (guides/sweep.ts). Last,
		// so a failing sweep cannot cost the site its retention pass or its
		// ratings, and rethrown for the same reason those are.
		try {
			const swept = await sweepGuideImages(env);
			logEvent("info", "guide_image_sweep_completed", { deleted: swept });
		} catch (err) {
			logError("guide_image_sweep_failed", err);
			throw err;
		}
	},
} satisfies ExportedHandler<RawBindings>;
