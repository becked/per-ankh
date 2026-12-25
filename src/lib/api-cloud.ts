// Cloud API client — fetch wrapper for the Per-Ankh Worker. Consumed by
// all cloud pages (`/`, `/auth/callback`, `/games`, `/games/[id]`,
// `/upload`).
//
// Configure via VITE_API_URL (see .env.example).

import type {
	ChallengeSetup,
	Criterion,
	Objective,
} from "$lib/challenges/types";
import type { FullGameData } from "$lib/parser/types";
import { cardSearch } from "$lib/og-card";
import {
	mapPictureSourceUrl,
	mapPictureTransformedUrl,
} from "$lib/map-picture";
import type { ScreenshotReportReason } from "$lib/screenshots/report-reasons";
import type { ArticleDoc } from "$lib/articles/content";
import type { ArticleReportReason } from "$lib/articles/report-reasons";
import {
	DEFAULT_GLOBAL_PERIOD,
	DEFAULT_GLOBAL_SLICE,
} from "$lib/stats/global-facets";
import type { VideoArchive } from "$lib/tournament/video-archive";
import type {
	ChartBundle,
	ChartBundleCore,
	GlobalPeriod,
	GlobalSlice,
	RecordsBundle,
	UserScope,
} from "$lib/stats/types";
import type { QueryCatalog, QueryResult } from "$lib/query/types";

const DEFAULT_API_BASE = "https://api.per-ankh.app/v1";
const API_BASE = (import.meta.env.VITE_API_URL ?? DEFAULT_API_BASE) as string;

// Result row returned by cloudApi.searchUsers — drives the
// UserAutocomplete. Intentionally narrow: discord_username for
// matching, display_name for human-recognizable disambiguation in the
// dropdown, discord_id + user_id for the eventual slot pre-link payload.
// No email, no avatar, no timestamps.
export interface UserSearchResult {
	user_id: string;
	discord_id: string;
	discord_username: string;
	display_name: string;
}

// Result row returned by cloudApi.searchPublicUsers — the "Players" group
// in the header search. The public-facing counterpart of UserSearchResult:
// no discord_id or discord_username field, and — the part that matters —
// discord_username is not a match key either, so this endpoint can't confirm
// a Discord-handle prefix. (`avatar_url` is a cdn.discordapp.com URL and so
// still carries the uploader's discord_id in its path, exactly as every other
// public payload's avatar does; that's the cost of rendering the avatar at
// all, and it's the handle, not the snowflake, that the PII stance protects.)
export interface PublicUserSearchResult {
	user_id: string;
	display_name: string;
	// The profile slug, null for a user who has none — the one identifier here
	// that is safe to publish, being derived from the display name the row
	// already carries. Also a match key: a user is findable by their slug, and
	// holding one makes them findable at all (it counts as public activity for
	// the endpoint's scoping).
	slug: string | null;
	avatar_url: string;
}

// A user-linked video/stream channel (public). `channel_id` is present on the
// self-service CRUD responses; the profile payload carries only platform + URL
// (all the tab gate and any "manage" link need).
export interface VideoChannel {
	platform: string;
	channel_url: string;
	channel_id?: string;
}

// The platform-owned fields of one video — the shape every attributed variant
// below extends. On its own it's a video with no uploader at all: a feed entry
// that named no author (a tournament playlist can hold one).
export interface RecentVideo {
	id: string;
	title: string;
	url: string;
	thumbnail_url: string | null;
	published_at: string;
	platform: string;
}

// A video plus the creator whose linked channel published it, so a surface can
// attribute the upload and link to the uploader's profile. What both
// channel-backed feeds return: the cross-creator home feed
// (GET /v1/creator-videos) and one profile's uploads
// (GET /v1/users/:id/videos), which carries it even though that tab renders
// the credit suppressed.
export interface CreatorVideo extends RecentVideo {
	user_id: string;
	display_name: string;
	// The creator's profile slug, null when they have none. Bare (not
	// `uploader_slug`): these three fields are the creator themself, and nothing
	// on a video row carries a competing slug. Feeds profileHref/ProfileLink.
	slug: string | null;
	avatar_url: string;
}

// A tournament-playlist video whose uploader is NOT a linked Per-Ankh user:
// attributed by the raw YouTube channel name + URL (no avatar, no profile link).
export interface YouTubeAttributedVideo extends RecentVideo {
	uploader_name: string;
	uploader_url: string;
}

// One video in a tournament's archive (GET /v1/tournaments/:id/video-archive)
// or the cross-tournament feed (GET /v1/tournament-videos). The uploader is
// attributed three ways: a linked Per-Ankh user arrives as a
// CreatorVideo (Discord identity, like the home feed); an unlinked YouTube
// channel as a YouTubeAttributedVideo (raw channel name/link); a feed that
// omitted the uploader as a plain RecentVideo.
export type TournamentVideo =
	RecentVideo | CreatorVideo | YouTubeAttributedVideo;

// One video in the site-admin featured set — the public feed
// (GET /v1/featured-videos) and the admin list (GET /v1/admin/featured-videos).
// Attributed exactly the same three ways — the Worker snapshots the video but
// joins a linked uploader's identity at read time — so VideoCard renders one of
// these no differently from a playlist entry.
export type FeaturedVideo = TournamentVideo;

// The body of POST /v1/admin/featured-videos: a snapshot of the video being
// featured, because it will outlive the feed it came from (a channel's RSS
// returns ~15 entries). The uploader's name and avatar are deliberately NOT
// snapshotted — `user_id` names a Per-Ankh uploader whose identity the read
// joins live, and `uploader_name`/`uploader_url` carry an unlinked YouTube
// channel. All three omitted is a video whose feed entry named no author.
export interface FeatureVideoRequest {
	platform: string;
	video_id: string;
	url: string;
	title: string;
	thumbnail_url: string | null;
	published_at: string;
	user_id?: string | null;
	uploader_name?: string | null;
	uploader_url?: string | null;
}

// Public profile fields returned by GET /v1/users/:user_id. No-auth read;
// used by the /users/[user_id] page to render the chrome when a visitor
// views someone else's library.
export interface UserProfile {
	user_id: string;
	display_name: string;
	avatar_url: string;
	// The user's profile URL (`/u/<slug>`), or null for one who has none —
	// a display name that slugified to nothing or collided, or a slug the user
	// released. Pass the whole profile to `profileHref` rather than reading this
	// directly: that helper is where the slug-vs-permalink choice lands (issue
	// #186 B6).
	slug: string | null;
	// All-time stats for the profile-header card — over every save except
	// challenge runs (visibility-scoped to the viewer), independent of the scope
	// selector on the page.
	summary: {
		total_games: number;
		win_rate: number | null;
		favorite_nation: string | null;
		favorite_day_of_week: number | null;
	};
	// Linked channels — drives whether the profile renders the "Videos" tab.
	// Empty when the user has linked none.
	channels: { platform: string; channel_url: string }[];
	// True iff the user holds a tournament slot OR has cast a match sitting —
	// drives whether the profile renders the "Tournaments" tab (the same role
	// `channels` plays for Videos). A dedicated caster who never plays still
	// gets the tab.
	tournament_participant: boolean;
	// Whether this user has any visible screenshot — the Screenshots tab's
	// trigger, the role `channels` plays for Videos. The shots themselves load
	// lazily via GET /v1/users/:id/screenshots when the tab opens.
	has_screenshots: boolean;
	// Whether this user has a published article — the Articles tab's trigger for a
	// visitor. The owner gets the tab regardless, since it is where they start
	// an article. The list loads lazily via GET /v1/users/:id/articles.
	has_articles: boolean;
	// Whether this user earned an achievement in any game the viewer can see —
	// the Achievements tab's trigger. Read over the "all" scope, so it does not
	// move with the scope row. The rows load lazily via
	// GET /v1/users/:id/achievements.
	has_achievements: boolean;
}

export interface UserMe {
	user_id: string;
	discord_id: string;
	display_name: string;
	// Lowercased Discord handle (mirrors the value stored on
	// tournament_slots.discord_username). Used by the signup popover to show
	// "Signed in as @username" so players know the exact identity they'll
	// be entered under.
	discord_username: string;
	avatar_url: string;
	// The caller's profile URL (`/u/<slug>`), null when they have none. Derived
	// at signup and renameable, so the account page treats this as the current
	// value rather than a permanent one.
	slug: string | null;
	// True iff the user is on the tournament allowlist, i.e. may *create*
	// tournaments. Drives the create-button visibility on /tournaments.
	// (Reads, signup, and granted-admin actions are open to all users.)
	// Not load-bearing for security — the worker re-checks create on the
	// server. The "beta" name is retained from the private-beta era.
	is_beta: boolean;
	// True iff the user's discord_id matches the ADMIN_DISCORD_ID secret on
	// the Worker. Gates the /admin/* SvelteKit routes. Not load-bearing for
	// security — the worker re-checks on every admin endpoint.
	is_admin: boolean;
	// Default visibility applied to the user's newly uploaded saves. TRUE =
	// public by default (the product default); FALSE = the user opted into
	// private-by-default. Re-imports preserve the existing game's visibility
	// and tournament uploads are forced public regardless.
	default_game_public: boolean;
	// Casting stream link (twitch/youtube), auto-attached to a match part when
	// this user takes the streamer slot. null = not set; the cast button then
	// offers a one-time input that remembers the link for later casts.
	stream_url: string | null;
	// Whether other players may be shown this user as a suggested opponent
	// (the product default; a user can opt out in Preferences). Read by that
	// toggle and by the Suggested tab, which tells an opted-out viewer that
	// the suggesting runs both ways.
	open_to_matches: boolean;
	// The user's IANA timezone id, null until they save one in Preferences.
	// The tournament scheduling DM prefers it over anything stored on a slot,
	// so it follows the player into a seat they're substituted into. Read by
	// the Preferences dropdown to tell a saved zone from the detected one.
	timezone: string | null;
	// ISO instant the account last accepted the rules text, null if it never
	// has. Read by the account page's terms section, which compares it with
	// TERMS_EFFECTIVE_AT ($lib/terms/effective) to say whether the acceptance
	// covers the current rules. Not a gate anywhere on the client: the uploader
	// and the article editor prompt off the endpoints' 403 TERMS_NOT_ACCEPTED,
	// so the agreement is collected by the surface that can act on it.
	terms_accepted_at: string | null;
}

// One seat of a save's roster on a games-list row. Present only when the
// caller asks for it (`listGames({ players: true })`) — the profile's Games
// tab is the one surface that names who a game was against.
export interface GameListPlayer {
	player_index: number;
	player_name: string;
	nation: string | null;
	is_human: boolean;
	// Whether this seat is on the winning team. A team game has more than one,
	// so the Games table names every winning nation from these rather than
	// from the row's single `winner_nation`.
	is_winner: boolean;
	// The account whose online_id claims this seat, when exactly one does;
	// null otherwise, including for every AI seat. Hand it to ProfileLink,
	// which renders its children bare on a null id.
	user_id: string | null;
	slug: string | null;
	// That account's Discord avatar, for PlayerAvatar. Null exactly when
	// user_id is, which is the unclaimed case PlayerAvatar has a sprite for.
	avatar_url: string | null;
}

export interface GameListItem {
	game_id: string;
	game_name: string | null;
	// Owner's renamed title for the save (null = never renamed; fall back to
	// game_name and then the nation/turns derivation via formatGameTitle).
	display_name: string | null;
	save_date: string | null;
	total_turns: number;
	user_nation: string | null;
	// The seat the uploader claimed (`player_summaries.is_uploader`), or null
	// for an observer upload. Reparse round-trips this so the same player (or
	// observer) is re-claimed. Not `user_nation`: that's derived from this
	// one, and a nation names two seats in a mirror matchup.
	uploader_player_index: number | null;
	user_won: boolean | null;
	winner_nation: string | null;
	victory_type: string | null;
	map_size: string | null;
	// The map script the save recorded (`MAPCLASS_*`) — label it with
	// mapScriptLabel, not formatEnum: the corpus carries both the short and
	// the `MapScript`-prefixed spellings and a trailing version digit.
	map_class: string | null;
	is_public: boolean;
	collection_id: number | null;
	created_at: string;
	parser_version: string;
	// The save's full roster, humans and AI, in player order — absent unless
	// the caller passed `players: true`. Absent and empty are different
	// things: the first says nobody asked, the second that the row has no
	// seat rows at all.
	players?: GameListPlayer[];
}

// A two-human game's momentum summary (issue #406): a headline and up to six
// turning points, written once by the Worker from the curve's largest swings
// (cloud/src/momentum-summary/). Each point is a turn range on the curve and
// one or two sentences about it, in turn order.
export interface MomentumSummary {
	headline: string;
	points: { start_turn: number; end_turn: number; sentence: string }[];
}

// Where a game's momentum summary stands (GET /v1/games/:id/momentum-summary):
// the summary row's status, "none" when the game has no row, and the summary
// once it is stored.
export interface MomentumSummaryStatus {
	status: "none" | "pending" | "done" | "failed";
	summary?: MomentumSummary;
}

export interface CollectionInfo {
	collection_id: number;
	name: string;
	is_default: boolean;
	game_count: number;
}

// Per-scope game counts for the home-page scope selector, shown on each
// built-in option the way collections show their own counts.
export interface ScopeCounts {
	all: number;
	public: number;
	vs_ai: number;
	mp: number;
	tournament: number;
	challenge: number;
}

export interface CollectionsListResponse {
	collections: CollectionInfo[];
	scope_counts: ScopeCounts;
}

export interface GameListResponse {
	games: GameListItem[];
	total: number;
}

// Admin view: same shape as GameListItem plus the owning user's user_id and
// display_name. Returned by GET /v1/admin/games/out-of-date.
export interface AdminGameListItem extends Omit<
	GameListItem,
	"is_public" | "collection_id"
> {
	user_id: string;
	owner_display_name: string;
	is_public: boolean;
	collection_id: number | null;
}

export interface AdminGameListResponse {
	games: AdminGameListItem[];
}

// Minimal id + display label per game. Returned by GET /v1/admin/games/all,
// which drives the reindex sweep.
export interface AdminGameIdListItem {
	game_id: string;
	game_name: string | null;
}

export interface AdminGameIdListResponse {
	games: AdminGameIdListItem[];
}

// Returned by GET /v1/admin/health, the admin Health tab. Both lists are
// ordered by the 7-day count, highest first.
export interface AdminHealth {
	server_errors: AdminHealthServerError[];
	refused_downloads: AdminHealthRefusedDownload[];
}

// 5xx responses for one route, status and error code.
export interface AdminHealthServerError {
	route: string;
	status: number;
	// Null for an unhandled throw, which is answered without a code, and for
	// rows written before the security-events tee recorded codes.
	error_code: string | null;
	last_24h: number;
	last_7d: number;
	// The latest failures, newest first, capped by the server.
	recent: AdminHealthFailure[];
}

export interface AdminHealthFailure {
	ts: string;
	// Finds the request's log lines in Workers Logs.
	request_id: string;
	// The path requested. Null on rows written before the tee recorded it.
	path: string | null;
}

// Refused downloads of one game's save or one challenge's map. A save download
// sets game_id and a map download challenge_id. `game` and `challenge` are the
// row as it stands now, and null once it has been deleted.
export interface AdminHealthRefusedDownload {
	game_id: string | null;
	challenge_id: string | null;
	game: {
		display_name: string | null;
		game_name: string | null;
		user_nation: string | null;
		total_turns: number | null;
	} | null;
	challenge: { number: number; title: string } | null;
	refused: string;
	last_24h: number;
	last_7d: number;
}

// Section filter shared by the admin list endpoints, so a sweep can be run over
// one slice of the corpus at a time. All optional; the server ANDs whatever is
// present. `from`/`to` are inclusive 'YYYY-MM-DD' bounds on the upload date
// (games.created_at, UTC).
export interface AdminGameFilterParams {
	user_id?: string;
	tournament_id?: string;
	from?: string;
	to?: string;
}

export interface AdminGameListOpts extends CallOpts {
	// Kept as one nested object (rather than flattened like ListGamesOpts)
	// because the admin page threads the whole section around: URL → load →
	// both list calls.
	filter?: AdminGameFilterParams;
}

// Wire shape for GET /v1/stats/players — the public /players page's
// games-played leaderboard. `other` is derived client-side (total minus
// the three counted categories: single-player, hotseat/LAN).
export interface PlayedGamesRow {
	user_id: string;
	display_name: string;
	// The player's profile slug, for `/u/<slug>` — null for a user who has
	// none, whose links fall back to the id permalink (profileHref decides).
	slug: string | null;
	// The player's Discord avatar (cdn.discordapp.com), resolved server-side
	// from their stored hash — always present, since Discord's default avatar
	// stands in for a user who never set one.
	avatar_url: string;
	duels_network: number;
	duels_cloud: number;
	ffas: number;
	total: number;
	// The crown tiebreak, per counted format: when the player reached that
	// format's count — the upload time of the match that got them there — and
	// whether they won it. Null/false for a format they have no games in.
	//
	// The board's crown goes to one player, and the field tied at the top is
	// most of the board at a season's start. `_at` settles it (earliest to
	// reach the number keeps it); `_won` settles the case `_at` can't, where
	// the two tied players got there by playing *each other* and so share one
	// match and one timestamp to the character.
	duels_network_at: string | null;
	duels_network_won: boolean;
	duels_cloud_at: string | null;
	duels_cloud_won: boolean;
	ffas_at: string | null;
	ffas_won: boolean;
}
export interface PlayerLeaderboardResponse {
	players: PlayedGamesRow[];
}

// What each version of the row shape changed. This table *is* the version:
// PLAYERS_SHAPE_VERSION below is its highest key, so a bump can't happen
// without saying what changed, and the two can't drift apart. Bump when a
// field is added to or dropped from PlayedGamesRow.
//
// The version rides along as `v` on every board request (the Worker reads
// since/until and ignores it) because a board's cache key is its URL, and
// every window answers `max-age=300`: a browser that fetched a season before
// a field existed would keep replaying the older shape until that expires, so
// a board renders behind a deploy that added one — avatarless rows for anyone
// who had just walked the archive. Bumping drifts the URL and orphans every
// stale entry at once, the same expiry-by-drift the stats bundles get from
// BUNDLE_SCHEMA_VERSION in their KV key.
const PLAYERS_SHAPE_CHANGELOG: Record<number, string> = {
	1: "user_id, display_name, and the per-format played counts",
	2: "avatar_url — the player's Discord avatar",
	3: "slug — the profile slug, so a row links straight to /u/<slug>",
	4: "duels_network_at/_won, duels_cloud_at/_won, ffas_at/_won — the crown tiebreak",
};
const PLAYERS_SHAPE_VERSION = Math.max(
	...Object.keys(PLAYERS_SHAPE_CHANGELOG).map(Number),
);

// Wire shape for GET /v1/home-summary — the three bundle fields the home page's
// stats panels draw, and nothing beside them. A projection of ChartBundleCore
// rather than a shape of its own, so a field can't drift from the bundle it is
// cut out of.
//
// `startingArchetypeWinRate` is the one field that is not the bundle's own: the
// Worker floors it at HOME_ARCHETYPE_MIN_GAMES before serving, because an
// archetype's rate IS the row and a rate off eleven games reads as a finding.
// So this field and /stats' differ for the same corpus, deliberately.
export type HomeStatsSummary = Pick<
	ChartBundleCore,
	"nationWinRate" | "capitalFamilyWinRate" | "startingArchetypeWinRate"
>;

// An envelope rather than a set of independently nullable fields: one KV entry
// answers for all of them, so they are present together or not at all, and the
// envelope makes any other combination unrepresentable. `summary` is null on a
// cache miss — the home page drops the whole stats region then.
//
// `records` comes from a second KV entry, so it is null on its own terms.
export interface HomeSummaryResponse {
	summary: HomeStatsSummary | null;
	records: HomeRecord[] | null;
}

// The seat holding a series' per-turn record at T60. `series` is a
// YIELD_SERIES key, and `name` is the handle the save records.
export interface HomeRecord {
	series: string;
	game_id: string;
	value: number;
	nation: string | null;
	name: string | null;
}

// Wire shape for GET /v1/games/public-recent — the marketing home's
// discovery feed. Includes the uploader's display name + a sparkline-ready
// per-turn victory-points series (`vp_series`) for each player.
export interface PublicRecentPlayer {
	player_index: number;
	player_name: string;
	nation: string | null;
	is_human: boolean;
	is_uploader: boolean;
	is_winner: boolean;
	final_points: number | null;
	cities_total: number | null;
	techs_completed: number | null;
	laws_count: number | null;
	vp_series: Array<{ turn: number; vp: number }>;
	// Per-turn P(this player wins) from the fitted momentum model. Empty for
	// FFA games, unknown winners, and rows not yet reindexed — the card falls
	// back to the VP sparkline then.
	momentum_series: Array<{ turn: number; p: number }>;
}

export interface PublicRecentGame {
	game_id: string;
	game_name: string | null;
	// Owner's renamed title (null = never renamed). RecentSaveCard doesn't
	// surface a formatted title today, but exposing it on the wire keeps
	// future home-page consumers consistent with the sidebar/header.
	display_name: string | null;
	user_nation: string | null;
	user_won: boolean | null;
	winner_nation: string | null;
	winner_name: string | null;
	victory_type: string | null;
	map_size: string | null;
	map_class: string | null;
	difficulty: string | null;
	total_turns: number;
	save_date: string | null;
	created_at: string;
	uploader_user_id: string;
	uploader_display_name: string;
	// The uploader's profile slug, null when they have none. Prefixed
	// because it sits on a game row rather than a user-shaped object — a bare
	// `slug` would read as the game's. Feeds profileHref/ProfileLink alongside
	// uploader_user_id; never render it directly.
	uploader_slug: string | null;
	uploader_avatar_url: string;
	players: PublicRecentPlayer[];
}

export interface PublicRecentGamesResponse {
	games: PublicRecentGame[];
}

// Which games GET /v1/games/browse lists: every public game ("everyone"), the
// caller's own, private ones included ("yours"), or the two together
// ("both"). The last two need a session.
export type GamesBrowseList = "everyone" | "yours" | "both";

// The sort orders GET /v1/games/browse offers. Newest first is the default.
export type GamesBrowseSort =
	"date_desc" | "date_asc" | "turns_desc" | "turns_asc";

export interface GamesBrowseOpts extends CallOpts {
	list?: GamesBrowseList;
	q?: string;
	// A nation any seat played.
	nation?: string;
	// A map script's zType, or MAPCLASS_RANDOM.
	map?: string;
	// A MAPSIZE_* zType.
	size?: string;
	sort?: GamesBrowseSort;
	// 1-based.
	page?: number;
}

// Wire shape for GET /v1/games/browse: one page of home-feed cards, and how
// many games the query matches in all.
export interface GamesBrowseResponse {
	games: PublicRecentGame[];
	total: number;
	page_size: number;
}

// Wire shape for GET /v1/tournaments/:id/latest-game: the tournament's most
// recently reported completed match, and the card of the game it links.
// `latest` is null when no completed match links a public game.
export interface TournamentLatestGame {
	tournament: {
		slug: string;
		name: string;
		division_a_name: string;
		division_b_name: string;
	};
	match: TournamentMatch;
	game: PublicRecentGame;
	// The game's `updated_at`, for gameMapPictureUrl.
	map_version: string;
}

export interface TournamentLatestGameResponse {
	latest: TournamentLatestGame | null;
}

// Wire shape for GET /v1/users/me/latest-public-game: the viewer's newest
// public game, challenge runs left out. `latest` is null when they have none.
export interface MyLatestPublicGameResponse {
	latest: {
		game: PublicRecentGame;
		// The game's `updated_at`, for gameMapPictureUrl.
		map_version: string;
	} | null;
}

// Worker response for POST /v1/games. First-time uploads get 201 with the
// minimal shape; re-imports (file_hash collision + newer parser_version)
// get 200 with `reimported: true` plus the version pair, so the client can
// distinguish "Uploaded" from "Updated" copy.
export interface UploadGameResponse {
	game_id: string;
	url: string;
	reimported?: boolean;
	from_version?: string;
	to_version?: string;
	// Set when the upload carried `challenge_id` and the run was accepted
	// onto the challenge's leaderboard.
	challenge_submitted?: boolean;
}

// One stored screenshot as a gallery reads it: every gallery, such as a game's
// Screenshots view, renders the same tile from this.
//
// Both URLs come from the Worker rather than being assembled here. `url` is
// the stored WebP on the public image host; `thumb_url` is the one Cloudflare
// Images transformation of it the tile uses, and its options are also what a
// delete has to purge — so a client that built its own would be a second copy
// of them, and a disagreement would show as a deleted image that keeps
// rendering.
export interface GameScreenshot {
	screenshot_id: string;
	game_id: string;
	url: string;
	thumb_url: string;
	// Of the stored variant. The lightbox reserves the image's box from them.
	width: number;
	height: number;
	caption: string | null;
	// `in_review` is a row only its own uploader is sent: the classifier
	// queued it, so nobody else's payload carries it, and the tile badges
	// itself so the owner knows why it is theirs alone. The badge is also
	// what makes the quota slot it holds visible — a queued row counts
	// against the caps and pins its game public. A taken-down row reaches no
	// payload at all, which is why `hidden` is not in this union.
	status: "published" | "in_review";
	// Starred, which is a site admin's decision — the `star` action
	// on POST /v1/admin/screenshots/:id/moderate. Sent to every viewer, because
	// it is a fact about the row rather than about who asked; what `is_admin`
	// decides is whether a tile renders the star that toggles it.
	//
	// A boolean rather than the `featured_at` column behind it: the control
	// reads starred-or-not, and the timestamp the strip orders by is the
	// server's to write — so an optimistic flip sets this field's whole truth
	// instead of standing a client clock in for a value it doesn't have.
	featured: boolean;
	// When it was uploaded, as an ISO instant — the Worker normalises the
	// column's `datetime('now')` text in SQL, so this is safe to hand to the
	// date helpers in $lib/utils/formatting. Rendered by the panel layout, the
	// one gallery shape with room to say more about a shot than its caption.
	created_at: string;
	// Present only on GET /v1/users/:id/screenshots: the profile tab shows
	// shots from across all of a user's games, so each tile names and links
	// the game it belongs to. Raw fields, formatted by formatGameTitle the way
	// every other surface formats a game's title.
	game?: ScreenshotGameFields;
}

// The game a screenshot belongs to, as every screenshot payload names it: raw
// title fields rather than a rendered string, because formatGameTitle is where
// every surface in the app derives a game's title. One type because three
// readers have it — the profile gallery, the admin queue, and the admin
// queue's featured list.
export interface ScreenshotGameFields {
	game_name: string | null;
	display_name: string | null;
	user_nation: string | null;
	total_turns: number | null;
}

// One tile of the home page's curated strip (issue #289, step 7): a starred
// screenshot, the game it came from, and who uploaded it.
//
// `game` is required where GameScreenshot leaves it optional — a tile on the
// landing page has no surrounding header to say which game it is from, so the
// strip always names one. `uploader` is here and on no other gallery payload
// for the same reason: the galleries are already under the name of the
// person whose shots they are, and this one spans everybody. Identity is
// joined live rather than snapshotted, so a rename follows.
//
// `status` rides along from the shared serializer and is always "published":
// a hidden screenshot can't be starred, and a takedown clears the star. So is
// `featured`, which is always true here — the star is what selects these rows.
export interface FeaturedScreenshot extends GameScreenshot {
	game: ScreenshotGameFields;
	uploader: {
		user_id: string;
		// Non-null, unlike the admin queue's: this payload's identity join is
		// an inner one over NOT NULL columns, so there is no nameless tile.
		display_name: string;
		slug: string | null;
		avatar_url: string;
	};
}

// The 201 from POST /v1/games/:id/screenshots: the row the Worker stored,
// plus the public img.per-ankh.app URLs it built from the object key.
export interface UploadedScreenshot {
	screenshot_id: string;
	game_id: string;
	url: string;
	thumb_url: string;
	width: number;
	height: number;
	size_bytes: number;
	caption: string | null;
	// `in_review` is a stored-but-hidden row: the classifier's uncertain
	// middle band routes to the admin queue, and only the uploader's own
	// galleries render it until an admin acts. An upload can therefore
	// succeed without becoming visible to anyone else, which is why the
	// uploader is told which of the two happened.
	status: "published" | "in_review";
	created_at: string;
}

// One open report on a screenshot, as the admin queue reads it. The reporter's
// identity is joined live rather than snapshotted, so a rename is reflected
// here too — the stance the featured-video read takes.
export interface ScreenshotReport {
	// One of SCREENSHOT_REPORT_REASONS ($lib/screenshots/report-reasons), which
	// is also where its label comes from. Typed as string because the Worker
	// can ship a reason a browser on the previous deploy doesn't know, and a
	// report that renders as a raw id is better than one that vanishes.
	reason: string;
	created_at: string;
	reporter: {
		user_id: string;
		display_name: string | null;
		slug: string | null;
	};
}

// One row of the admin moderation tab (issue #289, step 6) — the screenshot,
// who uploaded it, which game it is from, what the classifier thought, and
// what anyone has reported about it.
export interface ModerationScreenshot {
	screenshot_id: string;
	game_id: string;
	url: string;
	thumb_url: string;
	width: number;
	height: number;
	caption: string | null;
	created_at: string;
	// `in_review` is the classifier's uncertain band: hidden, but its object
	// is still in R2, so it is the one state `approve` can act on. `hidden`
	// means an admin took it down, which deleted the object — a closed
	// decision, and one neither list below actually carries: a takedown
	// resolves the reports that prompted it and clears the star, so the row
	// drops out of both legs. It is in the union because `status` describes a
	// row rather than a list, not because a surface should branch on it.
	status: "published" | "in_review" | "hidden";
	// The home strip's star (step 7 renders it). Null when unstarred.
	featured_at: string | null;
	uploader: {
		user_id: string;
		display_name: string | null;
		slug: string | null;
	};
	game: ScreenshotGameFields;
	// The probabilities stored on the row at upload, never recomputed, plus
	// which questions the CURRENT bands say tripped. Empty `tripped` on a
	// queued row means the band that queued it has since moved.
	clef: {
		is_old_world: number;
		contains_nsfw: number;
		contains_gore: number;
		is_a_photograph: number;
		game_screenshot_confidence: number;
		tripped: string[];
	};
	reports: ScreenshotReport[];
}

// Two lists, each in the order its surface wants: the queue is what needs a
// decision, oldest first, and `featured` is the home strip's inventory,
// newest first. A published screenshot with an open report is in both — it
// needs a decision and it is on the home page.
export interface ScreenshotModerationLists {
	queue: ModerationScreenshot[];
	featured: ModerationScreenshot[];
}

// ---------- Articles (issue #401) ----------

// Who wrote an article, joined live, so a rename follows.
export interface ArticleAuthor {
	user_id: string;
	display_name: string;
	slug: string | null;
	avatar_url: string;
}

// One of the signed-in author's articles, as their list and the editor read it.
// `title` and `rev` are the working copy's. `published` is null for a draft.
export interface OwnArticleSummary {
	article_id: string;
	// Set at first publish, then fixed. Null for a draft.
	slug: string | null;
	title: string;
	rev: number;
	updated_at: string;
	published: {
		title: string;
		published_at: string;
		first_published_at: string;
	} | null;
	// True for a draft, and for a published article edited since it was
	// published.
	has_unpublished_changes: boolean;
}

// One row of the author's own list: the summary plus its card's excerpt. A
// published article's excerpt is the published copy's; a draft's is the working
// copy's.
export interface OwnArticleListItem extends OwnArticleSummary {
	excerpt: string;
}

// The editor's load: the summary plus the working document.
export interface OwnArticle extends OwnArticleSummary {
	doc: ArticleDoc;
}

// A published article, as its page renders it.
export interface PublicArticle {
	article_id: string;
	slug: string;
	title: string;
	doc: ArticleDoc;
	published_at: string;
	first_published_at: string;
	// Whether it leads the home panel. For the site admin's control on the
	// page; every viewer is sent it.
	featured: boolean;
	author: ArticleAuthor;
}

// One row of the Articles tab a visitor sees on an author's profile.
export interface ProfileArticle {
	article_id: string;
	slug: string;
	title: string;
	excerpt: string;
	first_published_at: string;
}

// One article of the home page's Videos and articles panel.
export interface HomeArticle {
	article_id: string;
	slug: string;
	title: string;
	excerpt: string;
	// The first image in the published document, as stored. Null when it has
	// none.
	image_url: string | null;
	first_published_at: string;
	featured: boolean;
	author: ArticleAuthor;
}

// The 201 from POST /v1/articles/:id/images: the stored image and the address
// the editor inserts as the image node's `src`.
export interface UploadedArticleImage {
	image_id: string;
	url: string;
	width: number;
	height: number;
}

// One open report on an article, as the admin queue reads it. `reason` is one of
// ARTICLE_REPORT_REASONS, typed as string for the reason ScreenshotReport gives.
export interface ArticleReport {
	reason: string;
	created_at: string;
	reporter: {
		user_id: string;
		display_name: string | null;
		slug: string | null;
	};
}

export interface ModerationArticle {
	article_id: string;
	slug: string;
	title: string;
	published_at: string;
	first_published_at: string;
	featured: boolean;
	author: {
		user_id: string;
		display_name: string | null;
		slug: string | null;
	};
	reports: ArticleReport[];
}

// The article moderation tab: published articles with an open report, oldest
// report first, and the featured set, newest star first.
export interface ArticleModerationLists {
	queue: ModerationArticle[];
	featured: ModerationArticle[];
}

// The decisions POST /v1/admin/articles/:id/moderate takes. `takedown` is
// terminal: it deletes the article's images and closes the row.
export type ArticleModerationAction =
	"takedown" | "star" | "unstar" | "resolve_reports";

// The decisions POST /v1/admin/screenshots/:id/moderate takes. `takedown` and
// `approve` are not symmetric: a takedown deletes the stored object, so only a
// classifier-queued row can be approved, and approving a taken-down one is
// refused with 409 OBJECT_REMOVED.
export type ScreenshotModerationAction =
	"takedown" | "approve" | "star" | "unstar" | "resolve_reports";

export class ApiError extends Error {
	constructor(
		public status: number,
		public code: string | null,
		message: string,
		public payload?: unknown,
	) {
		super(message);
		this.name = "ApiError";
	}
}

export class UnauthorizedError extends ApiError {
	constructor() {
		super(401, "UNAUTHORIZED", "Unauthorized");
		this.name = "UnauthorizedError";
	}
}

export class DuplicateUploadError extends ApiError {
	constructor(public existingGameId: string) {
		super(409, "DUPLICATE", "You've already uploaded this save", {
			existing_game_id: existingGameId,
		});
		this.name = "DuplicateUploadError";
	}
}

export type FetchLike = typeof fetch;
export interface CallOpts {
	fetch?: FetchLike;
	// Explicit Cookie header for server-side load() calls in dev (where
	// localhost:1420 ↔ localhost:8787 isn't same-eTLD+1, so SvelteKit's
	// event.fetch won't auto-forward). Production uses the auto-forward
	// path between per-ankh.app and api.per-ankh.app.
	cookie?: string;
	// Caller-supplied abort signal. Lets the sidebar cancel an in-flight
	// next-page fetch when filters change so a stale response can't
	// overwrite the fresh accumulated array.
	signal?: AbortSignal;
}

export interface ListGamesOpts extends CallOpts {
	// Target user. Omitted → session user (legacy callers). When set ≠
	// session user, the Worker restricts results to is_public=1.
	userId?: string;
	limit?: number;
	offset?: number;
	// Scope row: a single selection ("all"/"public"/"vs_ai"/"mp"/
	// "tournament"/"challenge"/<collection_id>). The same scope drives the stats
	// bundle, so the Games tab and the charts stay in sync. Omitted → "all".
	scope?: UserScope;
	q?: string;
	nation?: string;
	result?: "win" | "loss";
	date?: string;
	// Games-tab sort key, e.g. "date_desc", "turns_asc", "name_asc".
	sort?: string;
	// Ask for each row's roster (GameListItem.players). Costs the Worker one
	// extra query per page, so only the Games tab — which names opponents —
	// turns it on.
	players?: boolean;
}

async function request(
	path: string,
	init: RequestInit & CallOpts = {},
): Promise<Response> {
	const { fetch: customFetch, cookie, ...rest } = init;
	const f = customFetch ?? fetch;
	const headers = new Headers(rest.headers);
	if (cookie) headers.set("Cookie", cookie);
	const res = await f(`${API_BASE}${path}`, {
		...rest,
		headers,
		credentials: "include",
	});

	if (res.ok) return res;

	let code: string | null = null;
	let message = res.statusText;
	let payload: unknown = null;
	if (res.headers.get("content-type")?.includes("application/json")) {
		try {
			payload = await res.json();
			if (payload && typeof payload === "object") {
				const body = payload as {
					code?: string;
					error?: string;
					message?: string;
				};
				if (typeof body.code === "string") code = body.code;
				if (typeof body.error === "string") message = body.error;
				if (typeof body.message === "string") message = body.message;
			}
		} catch {
			/* fall through */
		}
	}

	if (res.status === 401) throw new UnauthorizedError();
	if (
		res.status === 409 &&
		code === "DUPLICATE" &&
		payload &&
		typeof payload === "object" &&
		typeof (payload as Record<string, unknown>).existing_game_id === "string"
	) {
		throw new DuplicateUploadError(
			(payload as Record<string, string>).existing_game_id,
		);
	}
	throw new ApiError(res.status, code, message, payload);
}

async function postJson<T>(
	path: string,
	body: unknown,
	opts: CallOpts = {},
): Promise<T> {
	const res = await request(path, {
		...opts,
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});
	return res.json() as Promise<T>;
}

export interface CallbackResponse extends UserMe {
	// Server-validated post-login destination. Always a same-origin path.
	next: string;
}

// Serialize the admin sweep filter. Absent keys are omitted rather than sent
// empty, so an unfiltered call is byte-identical to the pre-filter one.
function adminFilterParams(filter?: AdminGameFilterParams): URLSearchParams {
	const qs = new URLSearchParams();
	if (!filter) return qs;
	if (filter.user_id) qs.set("user_id", filter.user_id);
	if (filter.tournament_id) qs.set("tournament_id", filter.tournament_id);
	if (filter.from) qs.set("from", filter.from);
	if (filter.to) qs.set("to", filter.to);
	return qs;
}

// One achievement the user earned across the profile's in-scope games
// (GET /v1/users/:user_id/achievements): how many of those games earned it,
// and the first of them by save date. `first` carries the raw title fields
// formatGameTitle reads; its `turn` is null when the save still held the
// achievement queued, which records no turn.
export interface EarnedAchievement {
	achievement: string;
	game_count: number;
	first: {
		game_id: string;
		game_name: string | null;
		display_name: string | null;
		user_nation: string | null;
		total_turns: number;
		save_date: string | null;
		turn: number | null;
	};
}

// How a stats selection is spelled, for the endpoints each corpus serves,
// such as the chart bundle and its record boards. One spelling rather than one
// per endpoint, because the Worker answers the bundle and the records from one
// cache key — a divergence here would be a second spelling of one entry, and
// the kind that only shows up as a doubled aggregation. A caller the Worker
// does not cache, such as the profile's achievements read, still takes the
// same scope selection as the bundle.
//
// Each component is omitted at its default, so the default view has one
// canonical URL and therefore one edge-cache entry rather than several
// spellings of one bundle.
function userStatsQuery(scope?: UserScope): string {
	return scope != null && scope !== "all"
		? `?scope=${encodeURIComponent(String(scope))}`
		: "";
}

function globalStatsQuery(
	slice?: GlobalSlice,
	nation?: string | null,
	period?: GlobalPeriod,
): string {
	const params = new URLSearchParams();
	if (slice != null && slice !== DEFAULT_GLOBAL_SLICE)
		params.set("slice", slice);
	if (nation) params.set("nation", nation);
	if (period != null && period !== DEFAULT_GLOBAL_PERIOD)
		params.set("period", period);
	const qs = params.toString();
	return qs ? `?${qs}` : "";
}

// A ZIP download as `{ blob, filename }`, the filename taken from
// Content-Disposition. RFC 6266: prefer filename*=UTF-8'' over plain
// filename when both are present so non-ASCII game names land correctly.
// Shared by the ZIP downloads, such as the article export.
async function downloadResponse(
	res: Response,
	fallbackFilename: string,
): Promise<{ blob: Blob; filename: string }> {
	const blob = await res.blob();
	const cd = res.headers.get("content-disposition") ?? "";
	const utf8Match = cd.match(/filename\*=UTF-8''([^;]+)/i);
	const asciiMatch = cd.match(/filename="([^"]+)"/);
	let filename = fallbackFilename;
	if (utf8Match) {
		try {
			filename = decodeURIComponent(utf8Match[1]);
		} catch {
			if (asciiMatch) filename = asciiMatch[1];
		}
	} else if (asciiMatch) {
		filename = asciiMatch[1];
	}
	return { blob, filename };
}

// The link-preview image for one public game — what a game page's `og:image`
// points at (src/routes/games/[id]/+layout.ts).
//
// A URL rather than a fetch, which is why it sits beside `cloudApi` instead
// of in it: nothing here requests the bytes. It is here, and not built at the
// call site, because `API_BASE` is this module's — the Worker's address
// belongs in one place whether the caller means to read the response or hand
// the URL to a crawler.
//
// The URL carries the two halves of the cache key the Worker's long TTL
// stands on, because without them a card that changed would keep being served:
//
//   - `v`, the game's `updated_at`. Every writer of a *game row* bumps it, the
//     admin reindex included. It does not move for a change to anything the
//     card reads from another table — most visibly the uploader's display
//     name, which `users` refreshes on every Discord login (cloud/src/auth.ts).
//     A rename reaches an already-stored card only when the game is next
//     written; that staleness is accepted rather than fixed, since the
//     alternative is bumping every one of a user's games on every login.
//   - `c`, the renderer version (`$lib/og-card`), which `v` cannot cover: a
//     deploy of a changed renderer purges nothing.
//
// The Worker redirects any other pair to this one, so a URL already pasted
// into a chat keeps answering — see cloud/src/og-card/handler.ts.
export function gameCardImageUrl(gameId: string, version: string): string {
	return `${API_BASE}/games/${gameId}/card.png?${cardSearch(version)}`;
}

// The link-preview image for one published article — what the article page's
// `og:image` points at (src/routes/articles/[slug]/+page.ts). Beside
// gameCardImageUrl for the same reason, and versioned the same way, with the
// article's `published_at` as `v`: every publish moves it, and a publish is the
// only way the title or excerpt can change. The author's display name
// moves neither, as the uploader's does not for a game.
export function articleCardImageUrl(
	articleId: string,
	publishedAt: string,
): string {
	return `${API_BASE}/articles/${articleId}/card.png?${cardSearch(publishedAt)}`;
}

// A game's map picture, as a page shows it: through the one transformation
// $lib/map-picture names, relative to the page so it is served on the site's
// own host. `version` is the game's `updated_at`. Under `vite dev` there is
// no transformation layer in front of the local Worker, so the page shows the
// Worker's PNG itself; hooks.server.ts adds the API origin to img-src for the
// same reason.
export function gameMapPictureUrl(gameId: string, version: string): string {
	const source = mapPictureSourceUrl(API_BASE, gameId, version);
	return import.meta.env.DEV ? source : mapPictureTransformedUrl(source);
}

export const cloudApi = {
	// --- Auth ---
	discordStart: (redirectUri: string, next: string | null, opts?: CallOpts) =>
		postJson<{ authorize_url: string }>(
			"/auth/discord/start",
			{
				redirect_uri: redirectUri,
				next: next ?? undefined,
			},
			opts,
		),

	discordCallback: (
		code: string,
		state: string,
		redirectUri: string,
		opts?: CallOpts,
	) =>
		postJson<CallbackResponse>(
			"/auth/discord/callback",
			{ code, state, redirect_uri: redirectUri },
			opts,
		),

	getMe: async (opts?: CallOpts): Promise<UserMe | null> => {
		try {
			const res = await request("/auth/me", opts);
			return res.json() as Promise<UserMe>;
		} catch (err) {
			if (err instanceof UnauthorizedError) return null;
			throw err;
		}
	},

	logout: async (opts?: CallOpts): Promise<void> => {
		await request("/auth/logout", { ...opts, method: "POST" });
	},

	// Update account preferences — send only the fields to change (partial
	// update). stream_url: string sets the casting link, null clears it.
	// Returns the full persisted settings so callers can reconcile.
	updateSettings: async (
		settings: {
			default_game_public?: boolean;
			stream_url?: string | null;
			open_to_matches?: boolean;
			timezone?: string | null;
		},
		opts?: CallOpts,
	): Promise<{
		default_game_public: boolean;
		stream_url: string | null;
		open_to_matches: boolean;
		timezone: string | null;
	}> => {
		const res = await request("/auth/settings", {
			...opts,
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(settings),
		});
		return res.json() as Promise<{
			default_game_public: boolean;
			stream_url: string | null;
			open_to_matches: boolean;
			timezone: string | null;
		}>;
	},

	// --- Video channels (self-service) ---
	// The signed-in user's linked channels.
	listMyChannels: async (opts?: CallOpts): Promise<VideoChannel[]> => {
		const res = await request("/auth/channels", opts);
		return (await (res.json() as Promise<{ channels: VideoChannel[] }>))
			.channels;
	},

	// Add or replace a channel. The Worker detects the platform from the URL
	// and resolves it to a native id; on bad/unresolvable input it throws an
	// ApiError whose message is safe to show the user.
	addChannel: (
		url: string,
		opts?: CallOpts,
	): Promise<{ channel: VideoChannel }> =>
		postJson<{ channel: VideoChannel }>("/auth/channels", { url }, opts),

	// Remove the user's channel for a platform. Idempotent.
	removeChannel: async (platform: string, opts?: CallOpts): Promise<void> => {
		await request(`/auth/channels/${encodeURIComponent(platform)}`, {
			...opts,
			method: "DELETE",
		});
	},

	// --- Featured videos (the user's own) ---
	// The signed-in user's featured videos, newest first — their pick of their
	// own uploads, which GET /v1/users/:id/videos leads with for every visitor.
	// Read for the pin's state on each card and for the account page's Featured
	// tab; the public copy needs no request of its own, since it arrives at the
	// front of that read.
	listMyFeaturedVideos: async (opts?: CallOpts): Promise<CreatorVideo[]> => {
		const res = await request("/auth/featured-videos", opts);
		return (await (res.json() as Promise<{ videos: CreatorVideo[] }>)).videos;
	},

	// Feature one of the user's own videos. Named by platform + id, not sent as
	// a snapshot like featureVideo above: the Worker takes the snapshot from the
	// user's own channel feeds, so nothing a caller types reaches a row that
	// renders on their public profile. A video that isn't in one of their linked
	// channels is refused with a user-safe ApiError message. Upserts, so
	// featuring one already in the set is a no-op refresh rather than an error.
	featureMyVideo: async (
		platform: string,
		videoId: string,
		opts?: CallOpts,
	): Promise<void> => {
		await postJson<{ ok: true }>(
			"/auth/featured-videos",
			{ platform, video_id: videoId },
			opts,
		);
	},

	// Unfeature one of the user's own. Idempotent on the server, so callers
	// don't need to handle 404.
	unfeatureMyVideo: async (
		platform: string,
		videoId: string,
		opts?: CallOpts,
	): Promise<void> => {
		await request(
			`/auth/featured-videos/${encodeURIComponent(platform)}/${encodeURIComponent(videoId)}`,
			{ ...opts, method: "DELETE" },
		);
	},

	// --- Games ---
	listGames: async (opts?: ListGamesOpts): Promise<GameListResponse> => {
		const params = new URLSearchParams();
		if (opts?.userId) params.set("user_id", opts.userId);
		if (opts?.limit != null) params.set("limit", String(opts.limit));
		if (opts?.offset != null) params.set("offset", String(opts.offset));
		if (opts?.scope != null && opts.scope !== "all") {
			params.set("scope", String(opts.scope));
		}
		if (opts?.q) params.set("q", opts.q);
		if (opts?.nation) params.set("nation", opts.nation);
		if (opts?.result) params.set("result", opts.result);
		if (opts?.date) params.set("date", opts.date);
		if (opts?.sort) params.set("sort", opts.sort);
		if (opts?.players) params.set("players", "1");
		const qs = params.toString();
		const res = await request(`/games${qs ? `?${qs}` : ""}`, {
			fetch: opts?.fetch,
			cookie: opts?.cookie,
			signal: opts?.signal,
		});
		return res.json() as Promise<GameListResponse>;
	},

	// Every game in the signed-in user's library whose stored parser_version
	// differs from `currentVersion`. Unpaginated — drives the account-page
	// bulk reparse, which must cover the whole library (listGames defaults to
	// 50 rows, so it can't be used here).
	listOutOfDate: async (
		currentVersion: string,
		opts?: CallOpts,
	): Promise<GameListResponse> => {
		const res = await request(
			`/games/out-of-date?version=${encodeURIComponent(currentVersion)}`,
			opts,
		);
		return res.json() as Promise<GameListResponse>;
	},

	// Public profile lookup. Returns null on 404 so the /users/[user_id]
	// page can render its own not-found view without exceptions.
	getUserProfile: async (
		userId: string,
		opts?: CallOpts,
	): Promise<UserProfile | null> => {
		try {
			const res = await request(`/users/${userId}`, opts);
			return res.json() as Promise<UserProfile>;
		} catch (err) {
			if (err instanceof ApiError && err.status === 404) return null;
			throw err;
		}
	},

	// The same profile, addressed by the user's slug — what /u/<slug> loads.
	// One builder serves every profile route on the Worker, so the payload is
	// identical to getUserProfile's; only the key differs. Unknown slugs 404,
	// returned as null for the same reason as above — including a slug that was
	// released since the link was made, which is a normal outcome and not an
	// error.
	getUserProfileBySlug: async (
		slug: string,
		opts?: CallOpts,
	): Promise<UserProfile | null> => {
		try {
			const res = await request(`/users/by-slug/${slug}`, opts);
			return res.json() as Promise<UserProfile>;
		} catch (err) {
			if (err instanceof ApiError && err.status === 404) return null;
			throw err;
		}
	},

	// Set the caller's profile URL — claiming one for an account that has none,
	// or renaming the one it has. A name someone else holds gets a 409, a
	// malformed or reserved one a 400, and a rename inside the cooldown a 429.
	// All arrive as ApiError with a message written to be shown to the user
	// verbatim, the 429's naming how long is left.
	//
	// The Worker trims and lowercases before validating, so mixed-case input
	// is legal; it returns the stored value, which is what callers should
	// render rather than what was typed.
	setSlug: (slug: string, opts?: CallOpts): Promise<{ slug: string }> =>
		postJson<{ slug: string }>("/users/me/slug", { slug }, opts),

	// Release the caller's profile URL, leaving them on the /users/<user_id>
	// permalink. Idempotent, and deliberately not subject to the rename
	// cooldown — but it does start one, so the next claim waits.
	//
	// The released name goes back into the pool immediately, so anyone may take
	// it and old /u/<name> links can end up pointing at someone else.
	releaseSlug: async (opts?: CallOpts): Promise<void> => {
		await request("/users/me/slug", { ...opts, method: "DELETE" });
	},

	// Recent videos merged across the target user's linked channels, newest
	// first. Public read; feeds the profile "Videos" tab. Each video is
	// attributed to that user — the tab hides the redundant credit, but it has
	// to be on the video for the admin star to snapshot it.
	getUserVideos: async (
		userId: string,
		opts?: CallOpts,
	): Promise<CreatorVideo[]> => {
		const res = await request(`/users/${userId}/videos`, opts);
		return (await (res.json() as Promise<{ videos: CreatorVideo[] }>)).videos;
	},

	// Site-admin: rebuild the rating cache and every player's suggested-opponent
	// list now rather than at the next nightly cron. Idempotent, no body.
	rebuildRatings: async (opts?: CallOpts): Promise<RatingsRebuildSummary> => {
		const res = await request("/admin/ratings/rebuild", {
			...opts,
			method: "POST",
		});
		return res.json() as Promise<RatingsRebuildSummary>;
	},

	// The signed-in viewer's suggested opponents — the whole of the profile's
	// Suggested tab.
	// There is no by-user-id form: a player sees only their own list, which the
	// Worker enforces by having no route that takes one.
	getMyOpponents: async (opts?: CallOpts): Promise<RecommendedOpponents> => {
		const res = await request("/users/me/opponents", opts);
		return res.json() as Promise<RecommendedOpponents>;
	},

	// The target user's tournament record — played + upcoming matches, and cast
	// appearances. Public read; feeds the profile "Tournaments" tab, loaded
	// lazily when that tab opens.
	getUserTournaments: async (
		userId: string,
		opts?: CallOpts,
	): Promise<UserTournamentsResponse> => {
		const res = await request(`/users/${userId}/tournaments`, opts);
		return res.json() as Promise<UserTournamentsResponse>;
	},

	// Cross-creator home feed: newest uploads across all users' linked channels,
	// merged newest-first. Public read; feeds the home page's Videos
	// and articles panel.
	getCreatorVideos: async (opts?: CallOpts): Promise<CreatorVideo[]> => {
		const res = await request("/creator-videos", opts);
		return (await (res.json() as Promise<{ videos: CreatorVideo[] }>)).videos;
	},

	// Cross-tournament home feed: newest uploads across every visible
	// tournament's admin-set playlist, merged newest-first. Public read; the home
	// load merges these with the creator feed into one list. Same
	// three-way-attributed entries as a tournament's own Videos tab.
	getTournamentVideos: async (opts?: CallOpts): Promise<TournamentVideo[]> => {
		const res = await request("/tournament-videos", opts);
		return (await (res.json() as Promise<{ videos: TournamentVideo[] }>))
			.videos;
	},

	// The site-admin featured set, newest video first. Public read — the curation
	// is admin-only, the result isn't; the home page puts the set at the front of
	// its Videos and articles panel.
	getFeaturedVideos: async (opts?: CallOpts): Promise<FeaturedVideo[]> => {
		const res = await request("/featured-videos", opts);
		return (await (res.json() as Promise<{ videos: FeaturedVideo[] }>)).videos;
	},

	// Owner GET — returns the blob with `is_public` and the uploader-identity
	// triple (`user_nation`, `user_won`, `user_display_name`) injected by the
	// Worker. `is_public` drives the visibility toggle's initial state; the
	// uploader fields let the detail view surface "becked (Tamil)" even when
	// the save itself has an empty winner_name.
	getGame: async (
		id: string,
		opts?: CallOpts,
	): Promise<
		FullGameData & {
			is_public?: boolean;
			// Uploader's opaque profile id — links the header's uploader line
			// to /users/:id. Optional for legacy/observer-mode safety.
			user_id?: string | null;
			user_nation?: string | null;
			// Raw uploader nation choice (null = observer), un-COALESCE'd —
			// the map view's opening player.
			uploader_nation?: string | null;
			// The claimed seat's player_index (null = observer). What the
			// owner's player picker checks against, and what the reparse from
			// the detail page round-trips — a nation can't do either, because
			// it can't tell two humans playing the same one apart.
			uploader_player_index?: number | null;
			user_won?: boolean | null;
			user_display_name?: string | null;
			// Uploader's profile slug, null when they have none. Prefixed
			// (Decision 1, #186): these fields are spread onto the game blob, so a
			// bare `slug` would read as the game's — and the detail page also holds
			// its tournament's slug.
			user_slug?: string | null;
			// Uploader's Discord avatar, for the header's uploader line.
			user_avatar_url?: string | null;
			display_name?: string | null;
			// Bumped by every writer of the game ROW, the admin reindex
			// included — not by a change to another table the card reads.
			// One of the two segments that version the link-preview card URL;
			// see gameCardImageUrl for what the other covers.
			// Optional for the same legacy/observer safety as the fields above.
			updated_at?: string | null;
			// The momentum panel's written summary, once the Worker has stored
			// one (issue #406). Absent until then.
			momentum_summary?: MomentumSummary;
			// True when this view may have started a summary attempt, which
			// GameMomentum then polls getMomentumSummaryStatus for. Absent
			// otherwise.
			momentum_summary_pending?: boolean;
		}
	> => {
		const res = await request(`/games/${id}`, opts);
		return res.json() as Promise<
			FullGameData & {
				is_public?: boolean;
				user_id?: string | null;
				user_nation?: string | null;
				uploader_nation?: string | null;
				uploader_player_index?: number | null;
				user_won?: boolean | null;
				user_display_name?: string | null;
				user_slug?: string | null;
				user_avatar_url?: string | null;
				display_name?: string | null;
				updated_at?: string | null;
				momentum_summary?: MomentumSummary;
				momentum_summary_pending?: boolean;
			}
		>;
	},

	// Signed-in only; a signed-out view never starts an attempt to wait for.
	getMomentumSummaryStatus: async (
		id: string,
		opts?: CallOpts,
	): Promise<MomentumSummaryStatus> => {
		const res = await request(`/games/${id}/momentum-summary`, opts);
		return res.json() as Promise<MomentumSummaryStatus>;
	},

	// Anonymous public read — no credentials, no auto-redirect to login.
	// Used as a fallback when getGame() returns 401 (the user isn't signed in
	// or doesn't own the game). 401 from this path means the game is
	// genuinely private; 404 means it doesn't exist.
	getPublicGame: async (
		id: string,
		opts?: CallOpts,
	): Promise<
		FullGameData & {
			user_id?: string | null;
			user_nation?: string | null;
			user_won?: boolean | null;
			user_display_name?: string | null;
			user_slug?: string | null;
			display_name?: string | null;
		}
	> => {
		const f = opts?.fetch ?? fetch;
		const headers = new Headers();
		// No credentials: include — anonymous read.
		const res = await f(`${API_BASE}/games/${id}`, { headers });
		if (res.status === 401) throw new UnauthorizedError();
		if (res.status === 404)
			throw new ApiError(404, "NOT_FOUND", "Game not found");
		if (!res.ok) {
			throw new ApiError(res.status, null, res.statusText);
		}
		return res.json() as Promise<
			FullGameData & {
				user_id?: string | null;
				user_nation?: string | null;
				user_won?: boolean | null;
				user_display_name?: string | null;
				user_slug?: string | null;
				display_name?: string | null;
			}
		>;
	},

	toggleVisibility: async (
		id: string,
		isPublic: boolean,
		opts?: CallOpts,
	): Promise<{ game_id: string; is_public: boolean }> => {
		const res = await request(`/games/${id}`, {
			...opts,
			method: "PATCH",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ is_public: isPublic }),
		});
		return res.json() as Promise<{ game_id: string; is_public: boolean }>;
	},

	// Rename (or clear) the owner-editable display title. Pass a trimmed,
	// non-empty string to set; pass null to clear (formatGameTitle then falls
	// back to the save's original game_name and ultimately the nation/turns
	// derivation). Empty / whitespace strings are rejected by the worker —
	// the caller should normalize to `null` before calling.
	renameGame: async (
		id: string,
		displayName: string | null,
		opts?: CallOpts,
	): Promise<{ game_id: string; display_name: string | null }> => {
		const res = await request(`/games/${id}`, {
			...opts,
			method: "PATCH",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ display_name: displayName }),
		});
		return res.json() as Promise<{
			game_id: string;
			display_name: string | null;
		}>;
	},

	// Correct which player the owner was on this save — the pick made in the
	// upload picker, which decides the nation and win recorded for them and
	// the seat the duel ratings attribute to. Pass a human's player_index, or
	// null for observer ("I didn't play in this game"). The Worker re-derives
	// the stored values from the blob it already holds; nothing is reparsed.
	// Throws ApiError(409, UPLOADER_LOCKED_TOURNAMENT) for a save linked to a
	// tournament match, where the slot mapping records the pick.
	setUploaderPlayer: async (
		id: string,
		uploaderPlayerIndex: number | null,
		opts?: CallOpts,
	): Promise<{
		game_id: string;
		uploader_player_index: number | null;
		user_nation: string | null;
		user_won: boolean | null;
	}> => {
		const res = await request(`/games/${id}`, {
			...opts,
			method: "PATCH",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ uploader_player_index: uploaderPlayerIndex }),
		});
		return res.json() as Promise<{
			game_id: string;
			uploader_player_index: number | null;
			user_nation: string | null;
			user_won: boolean | null;
		}>;
	},

	// Download the save .zip for a game: the stored bytes for the owner, and
	// every <Player> Email blanked for anyone else. Auth required (any
	// logged-in user); the Worker enforces is_public-or-owner. Throws
	// UnauthorizedError on 401 — caller should open the sign-in dialog
	// ($lib/auth/sign-in). Throws ApiError(404) on private-not-owned (existence
	// hidden) and ApiError(429) on rate limit.
	downloadGame: async (
		id: string,
		opts?: CallOpts,
	): Promise<{ blob: Blob; filename: string }> => {
		const res = await request(`/games/${id}/download`, opts);
		return downloadResponse(res, `${id}.zip`);
	},

	uploadGame: async (
		formData: FormData,
		opts?: CallOpts,
	): Promise<UploadGameResponse> => {
		// Important: do NOT set Content-Type — the browser sets it with the
		// multipart boundary. Setting it manually breaks parsing.
		const res = await request("/games", {
			...opts,
			method: "POST",
			body: formData,
		});
		return res.json() as Promise<UploadGameResponse>;
	},

	deleteGame: async (id: string, opts?: CallOpts): Promise<void> => {
		await request(`/games/${id}`, { ...opts, method: "DELETE" });
	},

	// --- Screenshots (issue #289) ---

	// Attach a screenshot to a public game the caller owns. Multipart like
	// uploadGame — an `image` part carrying the WebP the browser re-encoded
	// ($lib/screenshots/downscale) plus an optional `caption` — so don't set
	// Content-Type; the browser's boundary is the point.
	//
	// Every refusal arrives as ApiError carrying a message written to be
	// shown verbatim, so callers don't restate the rule in a second place.
	// The one code worth branching on is 403 TERMS_NOT_ACCEPTED: it means the
	// terms below haven't been accepted, and it is charged no classifier call
	// and no rate-limit attempt, so accept-and-retry costs the user nothing.
	// 422 SCREENSHOT_REJECTED additionally carries `{ questions }` naming the
	// classifier questions that refused it — for the admin queue and the
	// logs; the message is what the uploader is shown.
	uploadScreenshot: async (
		gameId: string,
		formData: FormData,
		opts?: CallOpts,
	): Promise<{ screenshot: UploadedScreenshot }> => {
		const res = await request(`/games/${gameId}/screenshots`, {
			...opts,
			method: "POST",
			body: formData,
		});
		return res.json() as Promise<{ screenshot: UploadedScreenshot }>;
	},

	// One game's screenshots, newest first — a game's Screenshots view. Public
	// read on its own per-IP budget, with one viewer-dependent leg: a
	// review-band upload is sent to its own uploader, marked `in_review`, and
	// to nobody else until an admin publishes it.
	getGameScreenshots: async (
		gameId: string,
		opts?: CallOpts,
	): Promise<GameScreenshot[]> => {
		const res = await request(`/games/${gameId}/screenshots`, opts);
		return (await (res.json() as Promise<{ screenshots: GameScreenshot[] }>))
			.screenshots;
	},

	// One uploader's screenshots across all their games, newest first — the
	// profile Screenshots tab's lazy payload, on the same budget. Each row
	// carries its `game`, which the game read above leaves out. Both reads
	// send a classifier-queued row to its own uploader and to nobody else.
	getUserScreenshots: async (
		userId: string,
		opts?: CallOpts,
	): Promise<GameScreenshot[]> => {
		const res = await request(`/users/${userId}/screenshots`, opts);
		return (await (res.json() as Promise<{ screenshots: GameScreenshot[] }>))
			.screenshots;
	},

	// The admin-starred set, newest star first — the home page's curated strip,
	// and the only screenshot surface a visitor meets without navigating to a
	// game or a profile. Public read like the two above, but viewer-independent
	// and edge-cached for a minute, which is why it spends no per-IP budget: the
	// curation is admin-only, the result isn't.
	getFeaturedScreenshots: async (
		opts?: CallOpts,
	): Promise<FeaturedScreenshot[]> => {
		const res = await request("/featured-screenshots", opts);
		return (
			await (res.json() as Promise<{ screenshots: FeaturedScreenshot[] }>)
		).screenshots;
	},

	// Remove one of the caller's own screenshots. Permanent — the row, the
	// object, and the edge cache — and the remedy the HAS_SCREENSHOTS refusal
	// on a visibility change names, so a game with screenshots can be made
	// private again. A viewer who already loaded the image can keep seeing it
	// until the 2h Browser TTL expires, which no purge reaches.
	deleteScreenshot: async (
		gameId: string,
		screenshotId: string,
		opts?: CallOpts,
	): Promise<void> => {
		await request(`/games/${gameId}/screenshots/${screenshotId}`, {
			...opts,
			method: "DELETE",
		});
	},

	// Report a screenshot — moderation layer 2's entry point. Signed-in only
	// (a report names who filed it), and refused with 409 OWN_SCREENSHOT on
	// the caller's own shot, which has a delete instead.
	//
	// The answer is the same whether the report was recorded, had its reason
	// updated, or was dropped because an admin already resolved one from this
	// reporter: which of those happened is the queue's business, and a caller
	// who could tell them apart could read a moderation decision off it.
	reportScreenshot: async (
		gameId: string,
		screenshotId: string,
		reason: ScreenshotReportReason,
		opts?: CallOpts,
	): Promise<void> => {
		await postJson<{ ok: true }>(
			`/games/${gameId}/screenshots/${screenshotId}/report`,
			{ reason },
			opts,
		);
	},

	// Accept the current rules text, which screenshot uploads, article image
	// uploads and article publishing refuse without (403 TERMS_NOT_ACCEPTED).
	// Idempotent per text: a second call returns the original acceptance,
	// since a re-POST is not a second agreement. An acceptance of an earlier
	// text is replaced. There is no revoke — removing the content is the
	// reversible act.
	acceptTerms: (opts?: CallOpts): Promise<{ terms_accepted_at: string }> =>
		postJson<{ terms_accepted_at: string }>(
			"/users/me/terms",
			{ accepted: true },
			opts,
		),

	// --- Articles (issue #401) ---

	// A new draft with an empty working copy. 409 ARTICLE_DRAFT_LIMIT past the
	// unpublished-drafts cap.
	createArticle: async (
		title: string,
		opts?: CallOpts,
	): Promise<{ article: OwnArticle }> =>
		postJson<{ article: OwnArticle }>("/articles", { title }, opts),

	// The author's own article, for the editor. 404 for anyone else's.
	getOwnArticle: async (
		articleId: string,
		opts?: CallOpts,
	): Promise<{ article: OwnArticle }> => {
		const res = await request(`/articles/${articleId}`, opts);
		return res.json() as Promise<{ article: OwnArticle }>;
	},

	// The signed-in author's articles, drafts included, most recently edited
	// first.
	getMyArticles: async (opts?: CallOpts): Promise<OwnArticleListItem[]> => {
		const res = await request("/users/me/articles", opts);
		return (await (res.json() as Promise<{ articles: OwnArticleListItem[] }>))
			.articles;
	},

	// Autosave the working copy. `rev` is the revision the edit was made from;
	// 409 STALE_DRAFT means another tab saved since. The editor then stops
	// saving and asks the author to reload, rather than overwrite it. Not
	// classified.
	saveArticle: async (
		articleId: string,
		body: { title: string; doc: unknown; rev: number },
		opts?: CallOpts,
	): Promise<{ rev: number; updated_at: string }> => {
		const res = await request(`/articles/${articleId}`, {
			...opts,
			method: "PATCH",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
		});
		return res.json() as Promise<{ rev: number; updated_at: string }>;
	},

	// Run the text gate and publish the working copy. 422 ARTICLE_REJECTED
	// carries `{ questions }` and a message naming what tripped, written to be
	// shown; the published version, if any, stays live. 403
	// TERMS_NOT_ACCEPTED is the terms prompt, as on a screenshot upload. A
	// published article always has its slug: the publish sets it if unset.
	publishArticle: async (
		articleId: string,
		rev: number,
		opts?: CallOpts,
	): Promise<{ article: OwnArticle & { slug: string } }> =>
		postJson<{ article: OwnArticle & { slug: string } }>(
			`/articles/${articleId}/publish`,
			{ rev },
			opts,
		),

	// Delete one of the caller's articles, published or not, with its images.
	deleteArticle: async (articleId: string, opts?: CallOpts): Promise<void> => {
		await request(`/articles/${articleId}`, { ...opts, method: "DELETE" });
	},

	// The author's copy of their article (issue #447): a ZIP of the working copy
	// as Markdown, beside the images it references. 404 for anyone else's,
	// 429 RATE_LIMIT_ARTICLE_EXPORT past the hourly ceiling.
	exportArticle: async (
		articleId: string,
		opts?: CallOpts,
	): Promise<{ blob: Blob; filename: string }> => {
		const res = await request(`/articles/${articleId}/export`, opts);
		return downloadResponse(res, "article.zip");
	},

	// Upload an image into an article. Multipart, an `image` part carrying the
	// stored WebP variant ($lib/screenshots/downscale), so don't set
	// Content-Type. Screened like a game screenshot; only an accept is stored.
	uploadArticleImage: async (
		articleId: string,
		formData: FormData,
		opts?: CallOpts,
	): Promise<{ image: UploadedArticleImage }> => {
		const res = await request(`/articles/${articleId}/images`, {
			...opts,
			method: "POST",
			body: formData,
		});
		return res.json() as Promise<{ image: UploadedArticleImage }>;
	},

	// A published article by its slug. Public and edge-cached for a minute,
	// except for its author, whose read is never cached.
	getPublicArticle: async (
		slug: string,
		opts?: CallOpts,
	): Promise<PublicArticle> => {
		const res = await request(
			`/articles/by-slug/${encodeURIComponent(slug)}`,
			opts,
		);
		return (await (res.json() as Promise<{ article: PublicArticle }>)).article;
	},

	// One author's published articles, newest first publish first, for the
	// Articles tab on their profile. Public and edge-cached.
	getUserArticles: async (
		userId: string,
		opts?: CallOpts,
	): Promise<ProfileArticle[]> => {
		const res = await request(`/users/${userId}/articles`, opts);
		return (await (res.json() as Promise<{ articles: ProfileArticle[] }>))
			.articles;
	},

	// The home panel: featured articles first, then the newest. Public and
	// edge-cached; answers an empty list rather than an error when the read
	// fails.
	getHomeArticles: async (opts?: CallOpts): Promise<HomeArticle[]> => {
		const res = await request("/articles", opts);
		return (await (res.json() as Promise<{ articles: HomeArticle[] }>))
			.articles;
	},

	// Report a published article. Signed-in only; 409 OWN_ARTICLE on the caller's
	// own. The answer does not say whether the report was filed, corrected or
	// dropped, for the reason reportScreenshot gives.
	reportArticle: async (
		articleId: string,
		reason: ArticleReportReason,
		opts?: CallOpts,
	): Promise<void> => {
		await postJson<{ ok: true }>(
			`/articles/${articleId}/report`,
			{ reason },
			opts,
		);
	},

	// --- Admin (site-admin only; non-admin requests get 404) ---

	adminListOutOfDate: async (
		currentVersion: string,
		opts?: AdminGameListOpts,
	): Promise<AdminGameListResponse> => {
		const qs = adminFilterParams(opts?.filter);
		qs.set("version", currentVersion);
		const res = await request(`/admin/games/out-of-date?${qs}`, {
			fetch: opts?.fetch,
			cookie: opts?.cookie,
			signal: opts?.signal,
		});
		return res.json() as Promise<AdminGameListResponse>;
	},

	adminDownloadGame: async (
		id: string,
		opts?: CallOpts,
	): Promise<{ blob: Blob; filename: string }> => {
		const res = await request(`/admin/games/${id}/download`, opts);
		return downloadResponse(res, `${id}.zip`);
	},

	adminReparseUpload: async (
		userId: string,
		formData: FormData,
		opts?: CallOpts,
	): Promise<UploadGameResponse> => {
		const res = await request(`/admin/games/${userId}/reparse-upload`, {
			...opts,
			method: "POST",
			body: formData,
		});
		return res.json() as Promise<UploadGameResponse>;
	},

	// Every game's id + display label, for the admin reindex sweep — narrowed
	// to the section when `filter` is set.
	adminListAllGames: async (
		opts?: AdminGameListOpts,
	): Promise<AdminGameIdListResponse> => {
		const qs = adminFilterParams(opts?.filter).toString();
		const path = qs ? `/admin/games/all?${qs}` : "/admin/games/all";
		const res = await request(path, {
			fetch: opts?.fetch,
			cookie: opts?.cookie,
			signal: opts?.signal,
		});
		return res.json() as Promise<AdminGameIdListResponse>;
	},

	// Rebuild a single game's derived D1 tables from its stored R2 blob —
	// no re-parse, games row untouched. Backfills child-table columns added
	// after upload (e.g. game_player_turn.points).
	adminReindexGame: async (
		id: string,
		opts?: CallOpts,
	): Promise<{ reindexed: boolean }> => {
		const res = await request(`/admin/games/${id}/reindex`, {
			...opts,
			method: "POST",
		});
		return res.json() as Promise<{ reindexed: boolean }>;
	},

	// --- Article moderation (site admin) ---

	adminListArticles: async (
		opts?: CallOpts,
	): Promise<ArticleModerationLists> => {
		const res = await request("/admin/articles", opts);
		return res.json() as Promise<ArticleModerationLists>;
	},

	// One decision on one article. `takedown` is terminal, so the caller
	// confirms first.
	adminModerateArticle: async (
		articleId: string,
		action: ArticleModerationAction,
		opts?: CallOpts,
	): Promise<void> => {
		await postJson<{ ok: true }>(
			`/admin/articles/${articleId}/moderate`,
			{ action },
			opts,
		);
	},

	// --- Featured videos (site admin) ---
	// The whole curated set, newest video first — uncapped, for the Featured tab
	// that manages it. The public, capped read is getFeaturedVideos above.
	listFeaturedVideos: async (opts?: CallOpts): Promise<FeaturedVideo[]> => {
		const res = await request("/admin/featured-videos", opts);
		return (await (res.json() as Promise<{ videos: FeaturedVideo[] }>)).videos;
	},

	// Feature a video, by snapshot (see FeatureVideoRequest). Upserts, so
	// featuring one that's already in the set is a no-op refresh rather than an
	// error.
	featureVideo: async (
		video: FeatureVideoRequest,
		opts?: CallOpts,
	): Promise<void> => {
		await postJson<{ ok: true }>("/admin/featured-videos", video, opts);
	},

	// Unfeature. Idempotent on the server, so callers don't need to handle 404.
	unfeatureVideo: async (
		platform: string,
		videoId: string,
		opts?: CallOpts,
	): Promise<void> => {
		await request(
			`/admin/featured-videos/${encodeURIComponent(platform)}/${encodeURIComponent(videoId)}`,
			{ ...opts, method: "DELETE" },
		);
	},

	// --- Screenshot moderation (site admin) ---

	// The moderation tab's whole payload: the queue that needs a decision and
	// the starred set that is on the home page. Uncapped — the 5-per-game cap
	// bounds the table and both legs are small slices of it.
	adminListScreenshots: async (
		opts?: CallOpts,
	): Promise<ScreenshotModerationLists> => {
		const res = await request("/admin/screenshots", opts);
		return res.json() as Promise<ScreenshotModerationLists>;
	},

	// One decision on one screenshot. `takedown` is terminal — it deletes the
	// stored object and purges both its URLs — so the caller confirms first;
	// `approve` answers 409 OBJECT_REMOVED on a row that has already been
	// taken down, because there are no bytes left to publish.
	adminModerateScreenshot: async (
		screenshotId: string,
		action: ScreenshotModerationAction,
		opts?: CallOpts,
	): Promise<void> => {
		await postJson<{ ok: true }>(
			`/admin/screenshots/${screenshotId}/moderate`,
			{ action },
			opts,
		);
	},

	// --- Health (site admin) ---

	// The Health tab's whole payload: 5xx responses by route and refused
	// downloads by game or challenge, each counted over 24 hours and 7 days,
	// with the latest failures of each 5xx row.
	adminHealth: async (opts?: CallOpts): Promise<AdminHealth> => {
		const res = await request("/admin/health", opts);
		return res.json() as Promise<AdminHealth>;
	},

	getMyOnlineIds: async (opts?: CallOpts): Promise<string[]> => {
		const res = await request("/users/me/online-ids", opts);
		const body = (await res.json()) as { online_ids: string[] };
		return body.online_ids;
	},

	// DELETE /users/me/online-ids/:online_id — remove a manually-managed
	// link. Idempotent on the server, so callers don't need to handle 404.
	// IDs auto-relink on the next upload that contains them.
	removeOnlineId: async (onlineId: string, opts?: CallOpts): Promise<void> => {
		await request(`/users/me/online-ids/${encodeURIComponent(onlineId)}`, {
			...opts,
			method: "DELETE",
		});
	},

	// --- Stats ---
	// Aggregate ChartBundle for the user corpus — feeds Overview + Stats.
	// Owner sees private+public; visitor / anon sees public-only. Scoped
	// by the single scope selection (the scope row). Worker caches per
	// (user_id, viewerScope, scope); first-after-mutation is a miss, then
	// cached for subsequent reads.
	getUserStats: async (
		userId: string,
		opts?: CallOpts & { scope?: UserScope },
	): Promise<ChartBundle> => {
		const res = await request(
			`/users/${userId}/stats${userStatsQuery(opts?.scope)}`,
			opts,
		);
		return res.json() as Promise<ChartBundle>;
	},

	// The same corpus's record boards, off the bundle: the Records tab fetches
	// them when it opens rather than every stats load paying for rows only that
	// tab reads. Same scope selection as the bundle above, and the Worker
	// answers both from one build, so this is a cache read in the steady state.
	getUserRecords: async (
		userId: string,
		opts?: CallOpts & { scope?: UserScope },
	): Promise<RecordsBundle> => {
		const res = await request(
			`/users/${userId}/stats/records${userStatsQuery(opts?.scope)}`,
			opts,
		);
		return res.json() as Promise<RecordsBundle>;
	},

	// The achievements the user earned on their own seat, over the same scope
	// selection as the bundle — the profile's Achievements tab, fetched when it
	// opens. Uncached on the Worker: one grouped read of the user's games.
	getUserAchievements: async (
		userId: string,
		opts?: CallOpts & { scope?: UserScope },
	): Promise<EarnedAchievement[]> => {
		const res = await request(
			`/users/${userId}/achievements${userStatsQuery(opts?.scope)}`,
			opts,
		);
		return (
			await (res.json() as Promise<{ achievements: EarnedAchievement[] }>)
		).achievements;
	},

	// Aggregate ChartBundleCore over the whole public corpus — feeds /stats.
	// Session-gated — 401 without one, which is why this goes through the
	// credentialed `request` rather than a bare fetch. The payload is still the
	// same bytes for every viewer (which is what lets the Worker put an
	// s-maxage on a cookie-gated response).
	// The selection is a composition slice plus an optional nation and recency
	// window, spelled by globalStatsQuery. Served from the nightly precompute
	// in the steady state; a miss computes in the request, so a cold key is
	// slower and never a failure.
	getGlobalStats: async (
		opts?: CallOpts & {
			slice?: GlobalSlice;
			nation?: string | null;
			period?: GlobalPeriod;
		},
	): Promise<ChartBundleCore> => {
		const res = await request(
			`/stats${globalStatsQuery(opts?.slice, opts?.nation, opts?.period)}`,
			opts,
		);
		return res.json() as Promise<ChartBundleCore>;
	},

	// The same selection's record boards, fetched when /stats' Records tab
	// opens.
	getGlobalRecords: async (
		opts?: CallOpts & {
			slice?: GlobalSlice;
			nation?: string | null;
			period?: GlobalPeriod;
		},
	): Promise<RecordsBundle> => {
		const res = await request(
			`/stats/records${globalStatsQuery(opts?.slice, opts?.nation, opts?.period)}`,
			opts,
		);
		return res.json() as Promise<RecordsBundle>;
	},

	// --- Ad-hoc queries (issue #272) ---

	// The vocabulary a question may be composed from: sources, and the
	// dimensions, measures and filters each one offers.
	//
	// Fetched rather than baked into this bundle. The catalog is the Worker's
	// column allowlist, so a copy here would drift from the one the compiler
	// enforces — and the drift would surface as a picker offering a column the
	// endpoint 400s on. Public and outside every read budget: it reads nothing
	// and is the same bytes for every caller.
	getQueryCatalog: async (opts?: CallOpts): Promise<QueryCatalog> => {
		const res = await request("/query/catalog", opts);
		return res.json() as Promise<QueryCatalog>;
	},

	// Run one composed question. `selection` is the canonical query string the
	// builder already holds (`canonicalQuery`, $lib/query/selection) — passed
	// through rather than rebuilt, so the URL a person copied, the address bar
	// and the edge-cache key are one string.
	//
	// Session-gated, which is why this goes through the credentialed `request`.
	// The payload is still the same bytes for every viewer: `is_public = 1` is
	// the whole visibility rule and the catalog is the whole column allowlist,
	// so what the session gates is who may spend an ad-hoc aggregation.
	// An `ApiError` with code `INVALID_QUERY` names the key it refused.
	runQuery: async (
		selection: string,
		opts?: CallOpts,
	): Promise<QueryResult> => {
		const res = await request(`/query?${selection}`, opts);
		return res.json() as Promise<QueryResult>;
	},

	// Translate a question in plain language into a selection (issue #380).
	// Answers the canonical query string, which the page navigates to and
	// runQuery then answers. A refusal is an `ApiError` whose code says which:
	// ASK_DISABLED (the off switch), RATE_LIMIT_ASK_USER / _IP / _GLOBAL /
	// _BUDGET / _DAILY, ASK_UNAVAILABLE, ASK_UNSUPPORTED (the question names
	// something the catalog cannot express, and the message says what) or
	// ASK_UNMATCHED (a name or value matched nothing, and the message names it).
	askQuery: async (
		question: string,
		opts?: CallOpts,
	): Promise<{ selection: string }> => {
		const res = await request("/query/ask", {
			...opts,
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ question }),
		});
		return res.json() as Promise<{ selection: string }>;
	},

	// The home page's stats panels, over the unfaceted `duel` slice — a public,
	// trimmed projection of the same precomputed bundle getGlobalStats reads.
	//
	// Its own endpoint because /v1/stats is session-gated on who may spend a
	// whole-corpus aggregation and home is anonymous; this one can only read the
	// precomputed entry, and answers null when there isn't one.
	// Each field arrives whole (bar the server's archetype floor) — the top-7
	// row caps the panels draw are applied client-side, in $lib/home/home-stats.
	getHomeSummary: async (opts?: CallOpts): Promise<HomeSummaryResponse> => {
		const res = await request("/home-summary", opts);
		return res.json() as Promise<HomeSummaryResponse>;
	},

	// Anonymous discovery feed for the marketing home (/). Returns the 20
	// most recent is_public=1 games + uploader display name + per-turn
	// victory-points series for the home page's sparkline cards.
	listPublicRecent: async (
		opts?: CallOpts,
	): Promise<PublicRecentGamesResponse> => {
		const res = await request("/games/public-recent", opts);
		return res.json() as Promise<PublicRecentGamesResponse>;
	},

	// One page of games across every uploader. Defaults (everyone, newest
	// first, page 1) are left off the URL.
	browseGames: async (
		opts: GamesBrowseOpts = {},
	): Promise<GamesBrowseResponse> => {
		const params = new URLSearchParams();
		if (opts.list && opts.list !== "everyone") params.set("list", opts.list);
		if (opts.q) params.set("q", opts.q);
		if (opts.nation) params.set("nation", opts.nation);
		if (opts.map) params.set("map", opts.map);
		if (opts.size) params.set("size", opts.size);
		if (opts.sort && opts.sort !== "date_desc") params.set("sort", opts.sort);
		if (opts.page != null && opts.page > 1) {
			params.set("page", String(opts.page));
		}
		const qs = params.toString();
		const res = await request(`/games/browse${qs ? `?${qs}` : ""}`, {
			fetch: opts.fetch,
			cookie: opts.cookie,
			signal: opts.signal,
		});
		return res.json() as Promise<GamesBrowseResponse>;
	},

	// The signed-in viewer's newest public game.
	getMyLatestPublicGame: async (
		opts?: CallOpts,
	): Promise<MyLatestPublicGameResponse> => {
		const res = await request("/users/me/latest-public-game", opts);
		return res.json() as Promise<MyLatestPublicGameResponse>;
	},

	// Public site-wide leaderboard of games PLAYED per user, by category —
	// anyone's upload credits every human seat in it. `since`/`until`
	// (YYYY-MM-DD, until exclusive) narrow to games uploaded in a window —
	// the /players page's season boards, past ones included; omitted =
	// all-time.
	getPlayerLeaderboard: async (
		opts?: CallOpts & { since?: string; until?: string },
	): Promise<PlayerLeaderboardResponse> => {
		const params = new URLSearchParams();
		if (opts?.since) params.set("since", opts.since);
		if (opts?.until) params.set("until", opts.until);
		params.set("v", String(PLAYERS_SHAPE_VERSION));
		const res = await request(`/stats/players?${params}`, opts);
		return res.json() as Promise<PlayerLeaderboardResponse>;
	},

	// --- Collections ---
	listCollections: async (
		opts?: CallOpts & { userId?: string },
	): Promise<CollectionsListResponse> => {
		const qs = opts?.userId ? `?user_id=${opts.userId}` : "";
		const res = await request(`/collections${qs}`, opts);
		return res.json() as Promise<CollectionsListResponse>;
	},

	createCollection: async (
		name: string,
		opts?: CallOpts,
	): Promise<CollectionInfo> => {
		const res = await request("/collections", {
			...opts,
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ name }),
		});
		return res.json() as Promise<CollectionInfo>;
	},

	moveGameToCollection: async (
		gameId: string,
		collectionId: number,
		opts?: CallOpts,
	): Promise<void> => {
		await request(`/games/${gameId}`, {
			...opts,
			method: "PATCH",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ collection_id: collectionId }),
		});
	},

	// --- Tournaments (public reads) ---
	listTournaments: async (
		params: { status?: string; limit?: number; offset?: number } = {},
		opts?: CallOpts,
	): Promise<TournamentListResponse> => {
		const qs = new URLSearchParams();
		if (params.status) qs.set("status", params.status);
		if (params.limit !== undefined) qs.set("limit", String(params.limit));
		if (params.offset !== undefined) qs.set("offset", String(params.offset));
		const path = qs.toString() ? `/tournaments?${qs}` : "/tournaments";
		const res = await request(path, opts);
		return res.json() as Promise<TournamentListResponse>;
	},

	// `idOrSlug` here and on every read that names it — the page read, stats,
	// stats/games, stats/records and video-archive — is the tournament id *or*
	// its slug. The Worker resolves both forms in its read preamble
	// (loadTournamentForViewer, cloud/src/tournament/public.ts). Passing the
	// slug a route already has in `params` is what lets the stats page start
	// its two reads in the layout's wave instead of awaiting the layout for an
	// id first. `exportTournament` below is the one that still takes the id
	// alone: it goes through its own lookup.
	//
	// Everything a tournament page loads, in one read: detail, standings,
	// bracket and the whole match list. The tournament layout, the home page's
	// featured tournament and the upload page all make this read, and none
	// passes a parameter choosing parts, so all three ask for one URL. A page
	// load is one `tournament_view` charge.
	getTournamentPage: async (
		idOrSlug: string,
		opts?: CallOpts,
	): Promise<TournamentPage> => {
		const res = await request(`/tournaments/${idOrSlug}/page`, opts);
		return res.json() as Promise<TournamentPage>;
	},

	// The game linked to the tournament's most recently reported completed
	// match, such as the one /games shows for the featured tournament.
	getTournamentLatestGame: async (
		idOrSlug: string,
		opts?: CallOpts,
	): Promise<TournamentLatestGameResponse> => {
		const res = await request(`/tournaments/${idOrSlug}/latest-game`, opts);
		return res.json() as Promise<TournamentLatestGameResponse>;
	},

	// Plane A competition stats — standings (embedded, so no separate /standings
	// fetch) + caster leaderboard. Uncached server-side. See TournamentCompetitionStats.
	getTournamentStats: async (
		idOrSlug: string,
		opts?: CallOpts,
	): Promise<TournamentCompetitionStats> => {
		const res = await request(`/tournaments/${idOrSlug}/stats`, opts);
		return res.json() as Promise<TournamentCompetitionStats>;
	},

	// Plane B1 save-content stats over the tournament's completed-match games —
	// the ChartBundle core (no user-only Overview fields). Cached server-side.
	getTournamentGamesStats: async (
		idOrSlug: string,
		opts?: CallOpts,
	): Promise<ChartBundleCore> => {
		const res = await request(`/tournaments/${idOrSlug}/stats/games`, opts);
		return res.json() as Promise<ChartBundleCore>;
	},

	// The record boards over the same games, fetched when the tournament stats
	// page's Records tab opens.
	getTournamentRecords: async (
		idOrSlug: string,
		opts?: CallOpts,
	): Promise<RecordsBundle> => {
		const res = await request(`/tournaments/${idOrSlug}/stats/records`, opts);
		return res.json() as Promise<RecordsBundle>;
	},

	// Admin-only CSV export — returns a zip Blob (standings.csv + matches.csv).
	// Binary, so it returns the Blob rather than parsed JSON; `request` still
	// applies the shared auth + typed-error handling.
	exportTournament: async (
		tournamentId: string,
		opts?: CallOpts,
	): Promise<Blob> => {
		const res = await request(`/tournaments/${tournamentId}/export`, opts);
		return res.blob();
	},

	// The tournament's recorded games, grouped match -> part -> angle, with
	// uploader attribution on every video (Discord identity when the uploader is
	// a linked Per-Ankh user, else the raw YouTube channel). Public read; feeds
	// the tournament "Videos" tab. The Worker owns the grouping and the
	// attribution; see cloud/src/tournament/video-archive.ts.
	getTournamentVideoArchive: async (
		idOrSlug: string,
		opts?: CallOpts,
	): Promise<VideoArchive> => {
		const res = await request(`/tournaments/${idOrSlug}/video-archive`, opts);
		return res.json() as Promise<VideoArchive>;
	},

	// Championship predictions: every match's pick counts, the viewer's own
	// picks and the leaderboard. Public; a signed-out read has no `my_pick` and
	// `can_pick` false everywhere. Ids only — the page names the players from
	// the bracket the tournament layout already loaded.
	getTournamentPredictions: async (
		idOrSlug: string,
		opts?: CallOpts,
	): Promise<PredictionsResponse> => {
		const res = await request(`/tournaments/${idOrSlug}/predictions`, opts);
		return res.json() as Promise<PredictionsResponse>;
	},

	getGameTournamentLink: async (
		gameId: string,
		opts?: CallOpts,
	): Promise<{ link: GameTournamentLink | null }> => {
		const res = await request(`/games/${gameId}/tournament-link`, opts);
		return res.json() as Promise<{ link: GameTournamentLink | null }>;
	},

	// --- Challenge maps (docs/challenge-maps-design.md) ---
	// Every challenge, open and closed — the list page splits them itself.
	listChallenges: async (
		opts?: CallOpts,
	): Promise<{ challenges: ChallengeListItem[] }> => {
		const res = await request(`/challenges?status=all`, opts);
		return res.json() as Promise<{ challenges: ChallengeListItem[] }>;
	},

	getChallenge: async (
		number: number,
		opts?: CallOpts,
	): Promise<ChallengeDetailResponse> => {
		const res = await request(`/challenges/${number}`, opts);
		return res.json() as Promise<ChallengeDetailResponse>;
	},

	// Multipart like uploadGame: `meta` (the rules JSON), `data` (gzipped
	// parsed blob), `save` (the map ZIP). Don't set Content-Type.
	createChallenge: async (
		formData: FormData,
		opts?: CallOpts,
	): Promise<{ challenge: Challenge }> => {
		const res = await request("/challenges", {
			...opts,
			method: "POST",
			body: formData,
		});
		return res.json() as Promise<{ challenge: Challenge }>;
	},

	patchChallenge: async (
		number: number,
		body: PatchChallengeBody,
		opts?: CallOpts,
	): Promise<{ challenge: Challenge }> => {
		const res = await request(`/challenges/${number}`, {
			...opts,
			method: "PATCH",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
		});
		return res.json() as Promise<{ challenge: Challenge }>;
	},

	deleteChallenge: async (number: number, opts?: CallOpts): Promise<void> => {
		await request(`/challenges/${number}`, { ...opts, method: "DELETE" });
	},

	// The map ZIP. Session required (the raw save carries the creator's
	// online_id); shares the game-download rate limits.
	downloadChallengeMap: async (
		number: number,
		opts?: CallOpts,
	): Promise<{ blob: Blob; filename: string }> => {
		const res = await request(`/challenges/${number}/map`, opts);
		return downloadResponse(res, `challenge-${number}.zip`);
	},

	getGameChallengeLink: async (
		gameId: string,
		opts?: CallOpts,
	): Promise<{ link: GameChallengeLink | null }> => {
		const res = await request(`/games/${gameId}/challenge-link`, opts);
		return res.json() as Promise<{ link: GameChallengeLink | null }>;
	},

	// --- Tournaments (authenticated player) ---
	getMyTournaments: async (
		opts?: CallOpts,
	): Promise<{ tournaments: MyTournamentEntry[] }> => {
		const res = await request("/users/me/tournaments", opts);
		return res.json() as Promise<{ tournaments: MyTournamentEntry[] }>;
	},

	getMyAdminTournaments: async (
		opts?: CallOpts,
	): Promise<{ tournaments: MyAdminTournamentEntry[] }> => {
		const res = await request("/users/me/admin-tournaments", opts);
		return res.json() as Promise<{ tournaments: MyAdminTournamentEntry[] }>;
	},

	// --- Tournaments (create — allowlisted users only) ---
	createTournament: async (
		body: CreateTournamentBody,
		opts?: CallOpts,
	): Promise<{ tournament: TournamentDetail }> => {
		const res = await request("/tournaments", {
			...opts,
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
		});
		return res.json() as Promise<{ tournament: TournamentDetail }>;
	},

	// --- Tournaments (per-tournament admin) ---
	patchTournament: async (
		tournamentId: string,
		body: PatchTournamentBody,
		opts?: CallOpts,
	): Promise<{ tournament: TournamentDetail }> => {
		const res = await request(`/tournaments/${tournamentId}`, {
			...opts,
			method: "PATCH",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
		});
		return res.json() as Promise<{ tournament: TournamentDetail }>;
	},

	// Admin roster for the in-app management UI. Admin-gated; unlike the
	// public detail's owner/admins fields, this returns user_ids so the remove
	// controls have something to act on.
	listTournamentAdmins: async (
		tournamentId: string,
		opts?: CallOpts,
	): Promise<{ admins: TournamentAdmin[] }> => {
		const res = await request(`/tournaments/${tournamentId}/admins`, {
			...opts,
			method: "GET",
		});
		return res.json() as Promise<{ admins: TournamentAdmin[] }>;
	},

	// Grant another Per-Ankh user admin on this tournament. A granted admin can
	// act regardless of beta status — beta now gates only tournament creation.
	grantTournamentAdmin: async (
		tournamentId: string,
		userId: string,
		opts?: CallOpts,
	): Promise<{ admin: TournamentAdmin }> => {
		const res = await request(`/tournaments/${tournamentId}/admins`, {
			...opts,
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ user_id: userId }),
		});
		return res.json() as Promise<{ admin: TournamentAdmin }>;
	},

	// Revoke an admin. Server returns 409 CANNOT_REMOVE_CREATOR if userId is
	// the tournament creator.
	revokeTournamentAdmin: async (
		tournamentId: string,
		userId: string,
		opts?: CallOpts,
	): Promise<void> => {
		await request(`/tournaments/${tournamentId}/admins/${userId}`, {
			...opts,
			method: "DELETE",
		});
	},

	// Delete (cancel) a tournament. Server authorizes creator or site admin and
	// rejects completed tournaments (409 CANNOT_DELETE_COMPLETED — those are
	// CLI-only). The structure cascades; uploaded game blobs are kept.
	deleteTournament: async (
		tournamentId: string,
		opts?: CallOpts,
	): Promise<void> => {
		await request(`/tournaments/${tournamentId}`, {
			...opts,
			method: "DELETE",
		});
	},

	bulkCreateSlots: async (
		tournamentId: string,
		slots: Array<{
			division: Division;
			discord_username: string;
			swiss_seed?: number;
			// Optional pre-link via UserAutocomplete. When set, the
			// worker resolves the canonical discord_id + discord_username
			// from the users table — body's discord_username is treated as
			// a hint only. Slot is INSERTed as "claimed" (user_id populated)
			// with no OAuth-callback round trip needed.
			user_id?: string;
		}>,
		opts?: CallOpts,
	): Promise<{
		created: Array<{ slot_id: string; division: Division; swiss_seed: number }>;
	}> => {
		const res = await request(`/tournaments/${tournamentId}/slots`, {
			...opts,
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(slots),
		});
		return res.json() as Promise<{
			created: Array<{
				slot_id: string;
				division: Division;
				swiss_seed: number;
			}>;
		}>;
	},

	patchSlot: async (
		tournamentId: string,
		slotId: string,
		body: {
			discord_username?: string;
			division?: Division;
			swiss_seed?: number;
			// Pre-link a substitution to a registered user (from the slot
			// autocomplete). When set, the worker resolves the canonical
			// discord_username + discord_id and links the slot immediately —
			// no OAuth-callback claim needed.
			user_id?: string;
			// Player's answer to the tournament's optional signup question,
			// edited by an admin on the slots panel. null clears it; omit to
			// leave it untouched.
			signup_answer?: string | null;
			// The seat's own IANA zone, edited by an admin from the roster's
			// Zone column. The only writer once signups close. null clears it;
			// omit to leave it untouched. Rejected with 400 when the id isn't
			// one the Worker's Intl resolves.
			timezone?: string | null;
		},
		opts?: CallOpts,
	): Promise<void> => {
		await request(`/tournaments/${tournamentId}/slots/${slotId}`, {
			...opts,
			method: "PATCH",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
		});
	},

	deleteSlot: async (
		tournamentId: string,
		slotId: string,
		opts?: CallOpts,
	): Promise<void> => {
		await request(`/tournaments/${tournamentId}/slots/${slotId}`, {
			...opts,
			method: "DELETE",
		});
	},

	// Admin-only mid-tournament withdrawal: removes the player from all future
	// pairing and from championship qualifiers; their current pending match is
	// forfeited to the opponent. Server returns 409 during "setup" (delete the
	// slot instead) or "complete". reinstateSlot clears it (takes effect from
	// the next round generated).
	withdrawSlot: async (
		tournamentId: string,
		slotId: string,
		opts?: CallOpts,
	): Promise<void> => {
		await request(`/tournaments/${tournamentId}/slots/${slotId}/withdraw`, {
			...opts,
			method: "POST",
		});
	},

	reinstateSlot: async (
		tournamentId: string,
		slotId: string,
		opts?: CallOpts,
	): Promise<void> => {
		await request(`/tournaments/${tournamentId}/slots/${slotId}/withdraw`, {
			...opts,
			method: "DELETE",
		});
	},

	// Drag-and-drop reorder of swiss-phase slots. divisions.A and .B are the
	// desired display order (slot_ids); server renumbers swiss_seed = 1..N
	// within each and reassigns division for slots that moved across.
	// Setup-only on the server — call returns 409 if status !== "setup".
	reorderSlots: async (
		tournamentId: string,
		divisions: { A: string[]; B: string[] },
		opts?: CallOpts,
	): Promise<void> => {
		await request(`/tournaments/${tournamentId}/slots/reorder`, {
			...opts,
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ divisions }),
		});
	},

	// Admin-only occupant swap: trades the identities of two same-phase slots
	// (discord_username / discord_id / user_id / signup_answer). The seat — seed,
	// division, and every committed match — stays, so the two people simply trade
	// places in their pending matches. Used to unblock a pending match by swapping
	// a stuck player with a same-division player from another pending match. The
	// server refuses (409 SLOT_HAS_RESULTS) once either seat has any decided match
	// — including a bye — so results can never be reattributed; 409
	// TOURNAMENT_LOCKED blocks cross-division swaps after start. Caller refreshes
	// (invalidateAll) rather than reading the returned pair back.
	swapSlots: async (
		tournamentId: string,
		slotAId: string,
		slotBId: string,
		opts?: CallOpts,
	): Promise<void> => {
		await request(`/tournaments/${tournamentId}/slots/swap`, {
			...opts,
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ slot_a_id: slotAId, slot_b_id: slotBId }),
		});
	},

	// User-prefix search — powers the UserAutocomplete on the
	// admin's add-slot form. Requires a logged-in session (anonymous → 401);
	// returns up to `limit` users whose
	// lowercased discord_username starts with `q`. Returns an empty list
	// for q.length < 2 (still-typing floor; doesn't burn the per-user rate
	// limit). Throws ApiError(429, RATE_LIMIT_USER_SEARCH) past the ceiling.
	searchUsers: async (
		q: string,
		opts?: { limit?: number } & CallOpts,
	): Promise<{ users: UserSearchResult[] }> => {
		const params = new URLSearchParams({ q });
		if (opts?.limit !== undefined) {
			params.set("limit", String(opts.limit));
		}
		const res = await request(`/users/search?${params.toString()}`, {
			...opts,
			method: "GET",
		});
		return res.json() as Promise<{ users: UserSearchResult[] }>;
	},

	// People search for the header dropdown. Same session requirement and
	// still-typing floor as searchUsers, but a public payload (no Discord
	// fields) matched on display name / alias only, and narrowed to users
	// with public activity — a public game, a tournament slot, or a linked
	// video channel. Throws ApiError(429, RATE_LIMIT_USER_SEARCH_PUBLIC)
	// past its own, larger, per-user ceiling.
	searchPublicUsers: async (
		q: string,
		opts?: { limit?: number } & CallOpts,
	): Promise<{ users: PublicUserSearchResult[] }> => {
		const params = new URLSearchParams({ q });
		if (opts?.limit !== undefined) {
			params.set("limit", String(opts.limit));
		}
		const res = await request(`/users/public-search?${params.toString()}`, {
			...opts,
			method: "GET",
		});
		return res.json() as Promise<{ users: PublicUserSearchResult[] }>;
	},

	// Self-service tournament signup. The player picks a division and may
	// answer the tournament's optional signup question and give their IANA
	// timezone; the server creates a tournament_slots row keyed to their
	// session user. Gated server-side on status='setup' AND signups_open=1,
	// and the zone is stored only when the tournament asked for one
	// (collect_timezone) — the switch is the gate, not this call.
	signupForTournament: async (
		tournamentId: string,
		division: Division,
		signupAnswer?: string,
		timezone?: string | null,
		opts?: CallOpts,
	): Promise<{
		slot: { slot_id: string; division: Division; swiss_seed: number };
	}> => {
		const body: {
			division: Division;
			signup_answer?: string;
			timezone?: string;
		} = { division };
		if (signupAnswer !== undefined && signupAnswer.trim().length > 0) {
			body.signup_answer = signupAnswer.trim();
		}
		if (timezone != null && timezone.length > 0) {
			body.timezone = timezone;
		}
		const res = await request(`/tournaments/${tournamentId}/signup`, {
			...opts,
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
		});
		return res.json() as Promise<{
			slot: { slot_id: string; division: Division; swiss_seed: number };
		}>;
	},

	// Self-withdraw from a tournament. Allowed any time status='setup' —
	// even after the admin has closed signups, so a dropped-out player can
	// always vacate their slot before the tournament starts.
	withdrawFromTournament: async (
		tournamentId: string,
		opts?: CallOpts,
	): Promise<void> => {
		await request(`/tournaments/${tournamentId}/signup`, {
			...opts,
			method: "DELETE",
		});
	},

	// Single admin gate that flips setup → swiss and generates Round 1
	// for both divisions in one batch. Subsequent rounds advance
	// automatically on the server when a round's last match reports.
	startTournament: async (
		tournamentId: string,
		opts?: CallOpts,
	): Promise<{
		tournament: TournamentDetail;
		rounds: { division: Division; round_id: string; matches: number }[];
	}> => {
		const res = await request(`/tournaments/${tournamentId}/start`, {
			...opts,
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: "{}",
		});
		return res.json() as Promise<{
			tournament: TournamentDetail;
			rounds: { division: Division; round_id: string; matches: number }[];
		}>;
	},

	// Admin-only late pairing: add a match between two unpaired, active,
	// same-division slots to the still-open Swiss round — the catch-up game a
	// substitute needs when they were reinstated after the round was paired.
	// The map is auto-assigned by the same engine as round generation, and
	// the round won't auto-close until the added match is reported. Caller
	// refreshes (invalidateAll) rather than reading the returned match back.
	addRoundMatch: async (
		tournamentId: string,
		roundId: string,
		slotAId: string,
		slotBId: string,
		opts?: CallOpts,
	): Promise<void> => {
		await request(`/tournaments/${tournamentId}/rounds/${roundId}/matches`, {
			...opts,
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ slot_a_id: slotAId, slot_b_id: slotBId }),
		});
	},

	patchMatchMap: async (
		tournamentId: string,
		matchId: string,
		body: { map_pool_id?: string },
		opts?: CallOpts,
	): Promise<void> => {
		await request(`/tournaments/${tournamentId}/matches/${matchId}/map`, {
			...opts,
			method: "PATCH",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
		});
	},

	// Draw another map for a pending match by the same rules as round
	// generation (never the current script; fresh for both players when the
	// pool allows). Admin only.
	redrawMatchMap: async (
		tournamentId: string,
		matchId: string,
		opts?: CallOpts,
	): Promise<void> => {
		await request(
			`/tournaments/${tournamentId}/matches/${matchId}/map/redraw`,
			{
				...opts,
				method: "POST",
			},
		);
	},

	// Replace the scheduled parts of a match. Pending matches: admin or either
	// participant; decided matches (attach streams after the game): admin only.
	// Replace-all: send the full ordered parts list. Each caster's user_id
	// pre-links a Per-Ankh user (server snapshots the canonical username); name
	// alone is free text. Casters are ordered (streamer first). A part may omit
	// id when added (the server mints one). streams are youtube/twitch links with
	// optional labels. expected_rev echoes the parts_rev the editor loaded — the
	// worker 409s (CONFLICT) when the row moved on, instead of silently erasing
	// a concurrent writer's change.
	//
	// The response's `match` is the raw updated row plus the parsed parts we
	// wrote — NOT the fully-serialized GET shape (no display names/avatars).
	// Callers refresh via invalidateAll rather than consuming the body.
	patchMatchSchedule: async (
		tournamentId: string,
		matchId: string,
		body: {
			parts: {
				id?: string;
				scheduled_at: string | null;
				casters: { user_id: string | null; name: string | null }[];
				streams: { url: string; label?: string | null }[];
			}[];
			expected_rev?: number;
		},
		opts?: CallOpts,
	): Promise<void> => {
		await request(`/tournaments/${tournamentId}/matches/${matchId}/schedule`, {
			...opts,
			method: "PATCH",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
		});
	},

	// Caster self-service: add/move the CURRENT USER on a part's caster list.
	// role picks the slot ("streamer" takes index 0, bumping the current
	// streamer to co-caster; "cocaster" appends); omitted → streamer when the
	// part has no caster, else co-caster. streamUrl is the one-time "remember
	// my stream" path — it's saved to the account and auto-attached on this
	// and later streamer casts. Open to any logged-in user; pending matches
	// only. Responds 204 — callers refresh via invalidateAll.
	castMatchPart: async (
		tournamentId: string,
		matchId: string,
		partId: string,
		role?: "streamer" | "cocaster",
		streamUrl?: string,
		opts?: CallOpts,
	): Promise<void> => {
		await request(
			`/tournaments/${tournamentId}/matches/${matchId}/parts/${partId}/casters/me`,
			{
				...opts,
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					...(role ? { role } : {}),
					...(streamUrl ? { stream_url: streamUrl } : {}),
				}),
			},
		);
	},

	// Remove the current user from a part's caster list. Also allowed on
	// decided matches (dropping yourself is always additive-safe), so a caster
	// who never actually cast isn't stuck credited. Responds 204.
	uncastMatchPart: async (
		tournamentId: string,
		matchId: string,
		partId: string,
		opts?: CallOpts,
	): Promise<void> => {
		await request(
			`/tournaments/${tournamentId}/matches/${matchId}/parts/${partId}/casters/me`,
			{ ...opts, method: "DELETE" },
		);
	},

	// Pick the winner of a championship match, or change the pick. Open to any
	// signed-in user who isn't playing in it, until the match locks. Responds
	// 204 — callers refresh via invalidateAll.
	setMatchPrediction: async (
		tournamentId: string,
		matchId: string,
		slotId: string,
		opts?: CallOpts,
	): Promise<void> => {
		await request(
			`/tournaments/${tournamentId}/matches/${matchId}/prediction`,
			{
				...opts,
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ slot_id: slotId }),
			},
		);
	},

	// Clear the viewer's pick on a match. Same gates as setting it. 204.
	clearMatchPrediction: async (
		tournamentId: string,
		matchId: string,
		opts?: CallOpts,
	): Promise<void> => {
		await request(
			`/tournaments/${tournamentId}/matches/${matchId}/prediction`,
			{ ...opts, method: "DELETE" },
		);
	},

	// Pick the tournament champion, or change the pick, until the last first-
	// round match locks. 204.
	setChampionPrediction: async (
		tournamentId: string,
		slotId: string,
		opts?: CallOpts,
	): Promise<void> => {
		await request(`/tournaments/${tournamentId}/predictions/champion`, {
			...opts,
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ slot_id: slotId }),
		});
	},

	// Clear the viewer's champion pick while it is still open. 204.
	clearChampionPrediction: async (
		tournamentId: string,
		opts?: CallOpts,
	): Promise<void> => {
		await request(`/tournaments/${tournamentId}/predictions/champion`, {
			...opts,
			method: "DELETE",
		});
	},

	retroEditMatch: async (
		tournamentId: string,
		matchId: string,
		body: {
			winner_slot_id?: string | null;
			status?: "pending" | "complete" | "forfeit" | "bye";
			game_id?: string | null;
			notes?: string;
		},
		opts?: CallOpts,
	): Promise<{ match: TournamentMatch }> => {
		const res = await request(
			`/tournaments/${tournamentId}/matches/${matchId}`,
			{
				...opts,
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
			},
		);
		return res.json() as Promise<{ match: TournamentMatch }>;
	},

	transitionChampionship: async (
		tournamentId: string,
		body: { override_ranks?: string[] } = {},
		opts?: CallOpts,
	): Promise<{
		status: "championship";
		round_id: string;
		matches: number;
		qualifier_count: number;
		bracket_size: number;
		byes: number;
		seed_order: string[];
	}> => {
		const res = await request(
			`/tournaments/${tournamentId}/transition-championship`,
			{
				...opts,
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
			},
		);
		return res.json() as Promise<{
			status: "championship";
			round_id: string;
			matches: number;
			qualifier_count: number;
			bracket_size: number;
			byes: number;
			seed_order: string[];
		}>;
	},
} as const;

// --- Tournament types ---

export type TournamentStatus = "setup" | "swiss" | "championship" | "complete";
export type TournamentPhase = "swiss" | "championship";
export type Division = "A" | "B";

export interface TournamentListItem {
	tournament_id: string;
	slug: string;
	name: string;
	status: TournamentStatus;
	// True iff status='setup' AND the admin has opened signups. Used to drive
	// the "Open for signups" grouping in the list page and the badge on the
	// tournament card.
	signups_open: boolean;
	created_at: string;
	updated_at: string;
	// Swiss-phase config, mirrored from the tournaments row so the list card
	// can render a "Format" stat box without a second round-trip.
	swiss_wins_to_advance: number;
	swiss_losses_to_eliminate: number;
	swiss_max_rounds: number;
	// Length of the tournament's map_pool JSON array, parsed at
	// the worker. Zero when the JSON is corrupt (matches the detail page's
	// public-read leniency for the same column).
	map_pool_size: number;
	// Slot count for the tournament's current phase: championship/complete
	// → bracket size; setup/swiss → swiss signups.
	player_count: number;
	// Aggregated match progress for the active round of the tournament's
	// current phase. Swiss: the highest-numbered round, across both divisions.
	// Championship: the lowest round not yet fully decided, with
	// matches_total the count it will hold, because a later round's matches
	// are created one pair at a time. Null for setup/complete tournaments.
	active_round: {
		round_number: number;
		matches_total: number;
		matches_reported: number;
	} | null;
	// Champion identity for completed tournaments. Pulls the winner of the
	// final championship match through tournament_slots → users. Null for
	// any non-complete tournament or when the final match has no winner
	// recorded yet.
	champion: {
		display_name: string;
		avatar_url: string | null;
	} | null;
}

export interface TournamentListResponse {
	tournaments: TournamentListItem[];
	limit: number;
	offset: number;
}

// One entry in a tournament's map_pool: an instance of a map script with its
// own options. The same script may appear in multiple entries (e.g. Continent
// @ Duel and Continent @ Tiny). `options` is keyed by option zType → value
// (string choice or boolean toggle); the server pre-populates every applicable
// option with its XML default, so it's dense rather than sparse.
export interface MapPoolEntry {
	id: string;
	script: string;
	options: Record<string, string | boolean>;
}

// Input shape for create/patch: `id` is optional — the server assigns one to
// any entry that arrives without it (new entries added in the maps panel).
export type MapPoolEntryInput = {
	id?: string;
	script: string;
	options?: Record<string, string | boolean>;
};

// One external link in a tournament's "Links" menu. `url` is always an http(s)
// link (server-validated; see cloud LinkUrlSchema), rendered as an <a href>.
export interface TournamentLink {
	label: string;
	url: string;
}

export interface TournamentDetail {
	tournament_id: string;
	slug: string;
	name: string;
	description: string | null;
	status: TournamentStatus;
	division_a_name: string;
	division_b_name: string;
	swiss_wins_to_advance: number;
	swiss_losses_to_eliminate: number;
	swiss_max_rounds: number;
	map_pool: MapPoolEntry[];
	// Admin-curated external links shown in the header's "Links" menu (empty
	// array when none configured).
	links: TournamentLink[];
	// Admin-set YouTube playlist URL whose uploads feed the Videos tab. Null when
	// unset — the Videos tab is hidden entirely in that case.
	youtube_playlist_url: string | null;
	// Whether anyone has made a championship prediction. A complete tournament
	// shows its Predictions tab only when this is true.
	has_predictions: boolean;
	slot_counts: {
		swiss: number;
		championship: number;
		// Per-division swiss counts so the signup popover can show "Division A
		// (5 players)" without an extra query.
		swiss_by_division: { A: number; B: number };
	};
	// True iff status='setup' AND the admin has opened signups. Drives the
	// "Sign up" CTA on the detail page and the visibility of setup-phase
	// tournaments to non-admins.
	signups_open: boolean;
	// Optional freeform prompt shown on the signup form. Null when no question
	// is configured.
	signup_question: string | null;
	// Whether the signup form also asks the registrant for an IANA timezone.
	// False for every tournament that predates the switch, so an existing
	// signup form is unchanged until an admin turns it on.
	collect_timezone: boolean;
	// The caller's swiss slot in this tournament, if any. Drives the "you're
	// signed up" strip and Withdraw button. Null when the caller has no slot,
	// when there's no session, or when only a championship slot exists.
	viewer_slot: {
		slot_id: string;
		division: Division;
		swiss_seed: number;
	} | null;
	is_viewer_admin: boolean;
	// True iff the viewer is the tournament's creator. Combined with the global
	// user.is_admin flag, gates the in-app delete control.
	is_viewer_creator: boolean;
	// Admin roster for the header meta strip. owner = the creator (earliest
	// tournament_admins.granted_at); admins = co-admins added afterward (may be
	// empty). display_name + avatar_url are always present. owner is null only
	// for the degenerate case of a tournament with no admin rows.
	owner: { display_name: string; avatar_url: string } | null;
	admins: { display_name: string; avatar_url: string }[];
	// Admin-announced start time (full ISO instant; display date-only), shown
	// while in setup/sign-ups. Null until set.
	starts_at: string | null;
	// Set once when the tournament completes; shown as "Ended <date>". Null for
	// any non-complete tournament.
	completed_at: string | null;
	created_at: string;
	updated_at: string;
}

// Mirrors cloud/src/schemas/tournament.ts:PatchTournamentSchema. Narrower
// than Partial<TournamentDetail> on purpose: PATCH only accepts
// metadata/config edits, not the derived fields (slot_counts,
// is_viewer_admin) or immutable fields (tournament_id, slug, created_at).
// Valibot strips unknown keys server-side anyway, so this is type-hygiene
// rather than a security boundary.
export interface PatchTournamentBody {
	name?: string;
	description?: string | null;
	division_a_name?: string;
	division_b_name?: string;
	swiss_wins_to_advance?: number;
	swiss_losses_to_eliminate?: number;
	swiss_max_rounds?: number;
	map_pool?: MapPoolEntryInput[];
	// Full replacement of the tournament's links list (≤16). Each url must be an
	// http(s) link (server-enforced). Editable in every phase.
	links?: TournamentLink[];
	// Toggle self-service signups. Only valid in setup; PATCH rejects
	// re-opening once status moves past setup. handleStartTournament auto-
	// clears the flag on the setup → swiss transition.
	signups_open?: boolean;
	// Admin-announced start time as a full ISO-8601 instant, or null to clear.
	// Server validates via v.isoTimestamp(); send new Date(local).toISOString().
	starts_at?: string | null;
	// Optional freeform signup prompt, or null to clear.
	signup_question?: string | null;
	// Whether the signup form asks the registrant for their timezone.
	collect_timezone?: boolean;
	// Admin-set YouTube playlist URL (or null to clear). Server validates it as a
	// youtube.com playlist link or a bare playlist id; its uploads feed the
	// Videos tab. Editable in
	// every phase.
	youtube_playlist_url?: string | null;
}

// A tournament admin as returned by listTournamentAdmins / grantTournamentAdmin.
export interface TournamentAdmin {
	user_id: string;
	display_name: string;
	// The admin's profile slug, null when they have none. Bare — an admin
	// row is user-shaped, and the tournament's own slug isn't on it.
	slug: string | null;
	avatar_url: string;
	// The creator can't be removed from the admin list.
	is_creator: boolean;
}

// Mirrors cloud/src/schemas/tournament.ts:CreateTournamentSchema. `name`
// is the only required field — the public modal asks for name +
// description only and lets the server derive `slug` and apply SQL
// defaults from cloud/migrations/0006_tournaments.sql for everything
// else. `map_pool` may be omitted at create time; the setup → swiss
// transition enforces non-empty before match generation. The admin CLI
// uses the same shape and passes a richer payload.
export interface CreateTournamentBody {
	name: string;
	map_pool?: MapPoolEntryInput[];
	slug?: string;
	description?: string;
	division_a_name?: string;
	division_b_name?: string;
	swiss_wins_to_advance?: number;
	swiss_losses_to_eliminate?: number;
	swiss_max_rounds?: number;
}

export interface SlotStanding {
	slot_id: string;
	wins: number;
	losses: number;
	status: "active" | "advanced" | "eliminated";
	// True when an admin has withdrawn the player mid-tournament. Orthogonal to
	// `status` (a withdrawn player keeps their frozen record and may even be
	// 'advanced'); the UI renders a "Withdrawn" badge that takes precedence.
	withdrawn: boolean;
	buchholz_cut1: number;
	opponents_buchholz: number;
	cumulative: number;
	h2h: number;
	rank: number;
	tied_with: string[];
	// Display label resolved server-side: the claiming user's Discord display
	// name, falling back to the slot's stored name for unclaimed slots (the
	// name the admin typed when adding the player).
	display_name: string | null;
	user_id: string | null;
	// The claiming user's profile slug, null when the slot is unclaimed or the
	// occupant has none. Bare (not `slot_slug`): a standings row is
	// user-shaped and carries no tournament slug. Only ever paired with
	// `user_id` through profileHref/ProfileLink — a slug never makes a
	// null-`user_id` row linkable.
	slug: string | null;
	// Discord avatar URL of the claiming user, or null when the slot is
	// unclaimed (render the EFFECTUNIT_ENLIST_ICON fallback in that case).
	avatar_url: string | null;
	swiss_seed: number | null;
	// The player's answer to the tournament's optional signup question. Only
	// populated for admin viewers (null for everyone else); null also when the
	// player didn't answer. Admin-only display in the roster.
	signup_answer: string | null;
	// The occupant's IANA scheduling zone, already resolved account-first by
	// the worker (users.timezone via the slot's user_id, then the slot's own
	// column). Admin-only like signup_answer, with a reason of its own — a zone
	// is a coarse location signal. Null when neither is set; the DM then falls
	// back to signup_answer. See schedulingZone in $lib/tournament/slot-identity.
	timezone: string | null;
	// The seat's own stored zone, unresolved — the column the admin zone
	// editor seeds from and writes. Admin-only, like `timezone` above. It
	// differs from `timezone` exactly when the occupant's account zone is
	// outranking it, which is what SlotTimezoneCell says on the row.
	slot_timezone: string | null;
	// The slot's raw stored Discord handle. Only populated for admin viewers
	// (null for everyone else). The occupant editor seeds and compares against
	// this — never display_name — so editing the signup answer can't rewrite the
	// handle and unlink the slot. null also for unclaimed slots is fine (the
	// editor falls back to display_name, which equals the typed name there).
	discord_username: string | null;
}

// One entry in the combined-ranking response field. Rows span both divisions
// in seeding-cascade order. The championship-transition preview orders them
// by `auto_seed`, which is the bracket seed each qualifier gets.
export interface CombinedQualifier {
	slot_id: string;
	rank: number;
	wins: number;
	losses: number;
	status: "active" | "advanced" | "eliminated";
	withdrawn: boolean;
	h2h: number;
	buchholz_cut1: number;
	opponents_buchholz: number;
	cumulative: number;
	division: "A" | "B" | null;
	// Same server-resolved display label as SlotStanding.display_name.
	display_name: string | null;
	avatar_url: string | null;
	swiss_seed: number | null;
	// The bracket seed this slot gets if the championship transition runs
	// without an override; null for anyone who doesn't qualify. Not always
	// the row's position: a substitute is seeded on their own games, and
	// adjacent same-record seeds can swap to keep Swiss opponents apart until
	// the semifinals.
	auto_seed: number | null;
}

export interface StandingsResponse {
	tournament_id: string;
	divisions: {
		A: { name: string; standings: SlotStanding[] };
		B: { name: string; standings: SlotStanding[] };
	};
	// Present once the tournament is past 'setup'. Undefined during setup.
	combined_qualifier_ranking?: CombinedQualifier[];
}

// One counted appearance on the caster leaderboard: the match, and the instant
// its sitting started (ISO-8601 UTC, at or before the time of the request).
export interface CasterCast {
	match_id: string;
	scheduled_at: string;
}

// One row of the caster leaderboard (GET /v1/tournaments/:id/stats). user_id is
// set when the caster is a linked Per-Ankh user (else null, a free-text caster);
// display_name is the rendered label (linked user's current name, else `name`),
// avatar_url null for free-text casters. Only sittings that have started count,
// so a caster with nothing but bookings has no row. `casts` lists the counted
// sittings oldest first, and `appearances` is its length.
export interface CasterLeaderboardEntry {
	user_id: string | null;
	name: string | null;
	display_name: string | null;
	avatar_url: string | null;
	appearances: number;
	casts: CasterCast[];
}

// One nation a participant has fielded across the tournament, with their record
// on it (part of GET /v1/tournaments/:id/stats → player_picks).
export interface PlayerPickNation {
	nation: string;
	games: number;
	wins: number;
}

// One participant's civ portfolio. Keyed like the caster leaderboard (user_id
// when claimed, else the frozen snapshot username); picks are the nations
// fielded, most-used first. Rows arrive ordered by standings rank.
export interface PlayerPicksEntry {
	user_id: string | null;
	name: string | null;
	display_name: string | null;
	avatar_url: string | null;
	picks: PlayerPickNation[];
	total_games: number;
	total_wins: number;
}

// GET /v1/tournaments/:id/stats — Plane A competition stats. The standings block
// is the same shape /standings returns (embedded so the stats page makes one
// Plane-A fetch), always in the public (non-admin) shape.
export interface TournamentCompetitionStats {
	standings: StandingsResponse;
	caster_leaderboard: CasterLeaderboardEntry[];
	player_picks: PlayerPicksEntry[];
}

// GET /v1/tournaments/:id/predictions — mirrors PredictionsResponse in
// cloud/src/tournament/predictions.ts. Everything is keyed by match_id and
// slot_id; names and avatars come from the bracket.

// A pick's state: still changeable, locked in, scored, or cancelled (the
// matchup changed under it, or the match was a forfeit).
export type PredictionPickOutcome =
	"open" | "locked" | "correct" | "wrong" | "void";

export interface PredictionMatch {
	match_id: string;
	round_number: number;
	// What a correct pick on this match is worth.
	points: number;
	locked: boolean;
	// Picks that still describe this matchup. Always shown.
	pick_count: number;
	// slot_id → picks. Null until the match is decided, so nobody sees the
	// split while it can still be played.
	split: Record<string, number> | null;
	my_pick: { slot_id: string; outcome: PredictionPickOutcome } | null;
	// Whether the viewer can make or change a pick right now.
	can_pick: boolean;
}

export interface PredictionLeaderboardRow {
	user_id: string;
	// 1-based. Rows the tie-breaks can't separate share a rank (1, 1, 3).
	rank: number;
	avatar_url: string | null;
	display_name: string | null;
	slug: string | null;
	points: number;
	correct: number;
	champion_correct: boolean;
}

export interface PredictionsResponse {
	// Championship rounds in the full bracket (log2 of its size).
	total_rounds: number;
	// What a correct pick is worth in each round, round 1 first.
	round_points: number[];
	champion_points: number;
	matches: PredictionMatch[];
	champion: {
		open: boolean;
		pick_count: number;
		// slot_id → picks. Null until the tournament is complete.
		split: Record<string, number> | null;
		my_pick: {
			slot_id: string;
			outcome: "pending" | "correct" | "wrong" | "void";
		} | null;
		// Seats the viewer may pick as champion right now (still in, not
		// withdrawn). Empty when the pick is closed or the viewer is signed out.
		eligible_slot_ids: string[];
	};
	leaderboard: PredictionLeaderboardRow[];
}

export interface BracketSlot {
	slot_id: string;
	championship_seed: number | null;
	// Same server-resolved display label as SlotStanding.display_name.
	display_name: string | null;
	user_id: string | null;
	// Same profile slug as SlotStanding.slug, and bare for the same
	// reason. buildSlotMaps unions this with the standings' copy — a
	// championship-only slot has no standings row, so both loops must set it.
	slug: string | null;
	avatar_url: string | null;
	// Same admin-only scheduling zone as SlotStanding.timezone, with one more
	// rung: after the slot's own column, the zone of the Swiss seat it was
	// seeded from. The transition copies the occupant but not the zone.
	timezone: string | null;
	// Admin-only, like SlotStanding.signup_answer: this slot's own answer, else
	// the Swiss seat's. The DM falls back to it when no zone resolves.
	signup_answer: string | null;
}

export interface BracketRound {
	round_id: string;
	round_number: number;
	status: "pending" | "in_progress" | "complete";
	matches: TournamentMatch[];
}

export interface BracketResponse {
	tournament_id: string;
	slots: BracketSlot[];
	rounds: BracketRound[];
}

// One stream recording on a part: a stream/recording URL plus an optional human
// tag distinguishing it from the others ("alcaras POV", "Cast"). label is null
// when untagged.
export interface TournamentMatchPartStream {
	url: string;
	label: string | null;
}

// One caster on a part. Mirrors the slot-occupant model: user_id links a
// Per-Ankh user when picked (else null); name is the storage/edit value
// (canonical username when linked, free text otherwise); display_name is the
// rendered label and avatar_url resolves server-side from user_id (null for
// free-text casters). A part's casters are ordered — index 0 is the streamer,
// the rest co-casters.
export interface TournamentMatchPartCaster {
	user_id: string | null;
	name: string | null;
	display_name: string | null;
	// The linked user's profile slug, resolved server-side from user_id
	// like display_name and avatar_url. Bare (a caster is user-shaped); null for
	// free-text casters and for anyone without one.
	slug: string | null;
	avatar_url: string | null;
}

// One sitting of a match (migration 0029). id is stable within the match so
// edits/deletes target a part. scheduled_at is a full ISO-8601 UTC instant or
// null (not yet scheduled).
export interface TournamentMatchPart {
	id: string;
	scheduled_at: string | null;
	casters: TournamentMatchPartCaster[];
	streams: TournamentMatchPartStream[];
}

export interface TournamentMatch {
	match_id: string;
	round_id?: string;
	round_number?: number;
	phase?: TournamentPhase;
	division?: Division | null;
	slot_a_id: string;
	slot_b_id: string | null;
	// Assigned map_pool instance id; resolve options from tournament.map_pool.
	// map_script is the denormalized played MAPCLASS label. Both null for byes.
	map_pool_id: string | null;
	map_script: string | null;
	pick_order_winner_slot_id: string | null;
	status: "pending" | "complete" | "forfeit" | "bye";
	winner_slot_id: string | null;
	game_id: string | null;
	reported_by_user_id: string | null;
	reported_at: string | null;
	notes: string | null;
	// Linked game's turn count, surfaced on bracket matches only (the complete
	// header's "won the final in N turns" line). Null when no game was uploaded
	// for the match, and absent from non-bracket match payloads.
	total_turns?: number | null;
	// The match's 1-based place in its round, surfaced on bracket matches only.
	// A championship round after the first fills in as its pairs are decided,
	// so its matches are not a contiguous list: championshipCells places each
	// one by this. Absent from non-bracket match payloads.
	match_index?: number | null;
	// Display labels for the slot-occupant snapshot taken at report time
	// (migration 0024): resolved server-side from the snapshot user_id (the
	// occupant's *current* display name — presentation follows the profile,
	// identity stays pinned), falling back to the report-time name for
	// occupants who never claimed an account. Null for pending matches (no
	// snapshot) — renderers prefer these for non-pending matches and fall
	// through to the live slot-identity maps otherwise, so a later
	// substitution doesn't rewrite historical names/avatars.
	slot_a_display_name: string | null;
	slot_a_user_id: string | null;
	slot_b_display_name: string | null;
	slot_b_user_id: string | null;
	// Profile slug of each side's snapshot occupant, resolved from the
	// same server-side identity batch as the names and avatars — so a link and
	// the name beside it can't describe different people. Prefixed, like every
	// slot_a/b_* field. Null for pending matches (no snapshot; renderers fall
	// through to the live slot maps via matchSlotSlug), for unclaimed occupants,
	// and for anyone without one — all of which the id URL covers.
	slot_a_slug: string | null;
	slot_b_slug: string | null;
	// Raw stored Discord handle of each side's LIVE slot occupant (not the
	// snapshot). Only populated for admin viewers (null otherwise, and null for
	// pending/bye sides). The substitute editor seeds and compares against this
	// so opening it on a claimed slot can't rewrite the handle to the display
	// name and unlink the slot.
	//
	// REQUIRED, including on the public per-user endpoint's rows, even though
	// that endpoint omits all four keys outright rather than emitting them as
	// null (so these admin-only fields aren't in its contract at all for a later
	// change to quietly populate — the #110 leak shape). That absence is a
	// server-side guarantee, asserted for every viewer by
	// cloud/test/integration/tournament/user-tournaments.test.ts, which is where
	// it can actually be enforced. Mirroring it here as `?` would cost every
	// admin surface the guarantee that the fields are present in exchange for a
	// second copy of a rule the boundary test already holds — and the only two
	// readers (MatchPopover, sesh.ts) are unreachable from that endpoint.
	slot_a_discord_username: string | null;
	slot_b_discord_username: string | null;
	// Numeric Discord id of each side's LIVE slot occupant. Admin-only (null
	// otherwise, for pending/bye sides, and for unclaimed slots with no linked
	// account). Backs real `<@id>` mentions in the sesh export.
	slot_a_discord_id: string | null;
	slot_b_discord_id: string | null;
	// Avatar URLs resolved server-side from the snapshot user_ids. Null for
	// pending matches (no snapshot) and for slots whose occupant had no
	// claimed discord_id at report time — frontend falls through to live
	// data in those cases.
	slot_a_avatar_url: string | null;
	slot_b_avatar_url: string | null;
	// Nation each slot played, resolved server-side via the slot↔player_index
	// mapping against the linked game's player_summaries. Null when no save is
	// linked or the nation is unknown (bye, forfeit, admin-set, legacy match) —
	// the crest is shown only when this is present.
	slot_a_nation: string | null;
	slot_b_nation: string | null;
	// Starting-ruler archetype each slot was dealt, as the parser stores it
	// (e.g. "TRAIT_HERO_ARCHETYPE"), resolved from the same player_summaries
	// row as the nation and null in the same cases — the glyph is shown only
	// when this is present.
	slot_a_archetype: string | null;
	slot_b_archetype: string | null;
	// Scheduled parts (migration 0029). A match is one game played across one or
	// more sittings; each part carries its own time, caster, and stream links.
	// Empty until the match is scheduled. Editable by an admin or (while the
	// match is pending) either participant; decided matches are admin-only.
	parts: TournamentMatchPart[];
	// Optimistic-concurrency version of `parts`. Editors echo it back as
	// expected_rev on save; the worker 409s when the row moved on.
	parts_rev: number;
	// Persisted global "Match N" — a public handle assigned when the match is
	// created and kept for as long as its row exists (admins paste it into
	// Discord). Null for byes.
	match_number: number | null;
	// Client-only flag: true for synthesized championship bracket cells that
	// don't yet correspond to a real tournament_matches row. The server never
	// sets this. MatchPopover uses it to render a stripped-down preview view
	// (no map name / no retro-edit / no upload actions; substitute pencil
	// only on resolved sides).
	is_placeholder?: boolean;
}

// GET /v1/tournaments/:id/page — each part is the body its own endpoint
// returns to the same viewer. `matches` is the unfiltered match list, each row
// with its round's context.
export interface TournamentPage {
	tournament: TournamentDetail;
	standings: StandingsResponse;
	bracket: BracketResponse;
	matches: TournamentMatch[];
}

export interface MyTournamentEntry {
	tournament_id: string;
	slug: string;
	name: string;
	status: TournamentStatus;
	slot_id: string;
	division: Division | null;
	claim_banner_dismissed_at: string | null;
}

export interface MyAdminTournamentEntry {
	tournament_id: string;
	slug: string;
	name: string;
	status: TournamentStatus;
}

// --- GET /v1/users/:user_id/tournaments — one player's tournament record ---
//
// Public, and match-shaped rather than save-shaped: a tournament match links
// exactly one save, so a player's own library holds at most half their
// tournament games, pending matches have no save at all, and a cast isn't a
// game. Everything the profile's Tournaments tab renders arrives in this one
// lazy fetch (the Videos-tab precedent), including the compact per-tournament
// context the shared match table needs — the tab groups rows by tournament and
// hands each group its own, instead of fetching a TournamentDetail per group.

// One tournament in the player's record. The last three fields are there to
// satisfy the shared match table's MatchTableTournament context (declared in
// $lib/tournament/matches-table) structurally — the tab hands each group its own
// instead of fetching a TournamentDetail per group. Listed rather than inherited
// so this response shape stays independent of the table's prop contract.
export interface UserTournamentEntry {
	tournament_id: string;
	slug: string;
	name: string;
	status: TournamentStatus;
	// Paired with `status` for the shared status chip (headerStatusMeta).
	signups_open: boolean;
	division_a_name: string;
	division_b_name: string;
	map_pool: MapPoolEntry[];
}

// A match row: the shared TournamentMatch shape plus the tournament it groups
// under. The wire payload omits the four admin-only slot_a/b_discord_* keys —
// see the note on TournamentMatch for why that stays a server-side guarantee
// rather than a hole in this type.
export type UserTournamentMatch = TournamentMatch & { tournament_id: string };

// A cast row. Part-granularity: `part_id` names the sitting the player cast, so
// a single sitting of a two-sitting match is one row.
export type UserTournamentCast = UserTournamentMatch & { part_id: string };

// One suggested opponent. Everything here is either identity or a fact the
// viewer could have established by reading the profile — the rating model that
// picked them never leaves the Worker, so there is no probability, gap or
// score to render and none arrives.
export interface RecommendedOpponent {
	user_id: string;
	display_name: string;
	slug: string | null;
	avatar_url: string;
	// Their Discord profile, where the Message button is. Built by the Worker
	// from the snowflake it already puts inside avatar_url, so the page can
	// offer a DM without a discord_* field ever being on the wire.
	discord_url: string;
	// Rated games the pair has already played against each other.
	meetings: number;
	badges: OpponentBadge[];
	// A map from the community atlas' pool. Scripts suggested earlier on the
	// list are skipped. Of the rest, it is the script with the fewest rated
	// duels in the last 180 days, adding up each player's duels against anyone.
	// Resolved by the Worker to a name, its setup and a deep link.
	// Null when the recommender had no pool to pick from.
	map: SuggestedMap | null;
}

export interface SuggestedMap {
	// What to call it — the script, plus the variant where the pool holds
	// several of one script: "Coastal Rain Basin", "DOTA Jungle".
	name: string;
	// How it is set up, trimmed by the Worker to the part that tells this map
	// apart from its siblings in the pool: "Duel · wide". With `name` it
	// identifies the map, which is what a pasted message needs; the atlas link
	// answers point symmetry and mirroring.
	setting: string;
	// Deep link into owtournamentatlas.
	url: string;
}

export type OpponentBadge = "active_this_week" | "new_here";

// What a rebuild did. Counts only — the ratings themselves never leave the
// Worker, not even for an admin.
export interface RatingsRebuildSummary {
	users: number;
	ratable_duels: number;
	recommended: number;
	stats: {
		tournament: number;
		casual: number;
		deduped: number;
		casual_games_scanned: number;
		unresolved_opponent: number;
		ambiguous_online_id: number;
	};
}

export interface RecommendedOpponents {
	opponents: RecommendedOpponent[];
	// Whether the viewer has any rated multiplayer game at all — what separates
	// "you have not played one yet" from "nothing to suggest this week".
	rated: boolean;
}

export interface UserTournamentsResponse {
	user_id: string;
	tournaments: UserTournamentEntry[];
	matches: UserTournamentMatch[];
	casts: UserTournamentCast[];
	// Live slot occupant identity keyed by slot_id — the same maps the
	// per-tournament pages build client-side from standings + bracket. Load-
	// bearing for pending (upcoming) rows, whose display names, profile links and
	// avatars the match payload deliberately leaves null.
	slot_labels: Record<string, string>;
	slot_user_ids: Record<string, string | null>;
	// Prefixed: this payload's `tournaments[]` carry their own slugs.
	slot_slugs: Record<string, string | null>;
	slot_avatars: Record<string, string | null>;
}

// --- Challenge maps ---

export interface ChallengeUser {
	user_id: string;
	display_name: string;
	avatar_url: string;
	slug: string | null;
}

export interface Challenge {
	challenge_id: string;
	number: number;
	title: string;
	description: string | null;
	status: "open" | "closed";
	closes_at: string;
	created_at: string;
	updated_at: string;
	creator: ChallengeUser;
	setup: ChallengeSetup;
	objectives: Objective[];
	criteria: Criterion[];
	map_size_bytes: number;
	submission_count: number;
	runner_count: number;
}

export interface ChallengeLeaderboardEntry {
	rank: number;
	submission_id: string;
	game_id: string;
	game_name: string | null;
	score_turn: number;
	earliest_turn: number | null;
	submitted_at: string;
	user: ChallengeUser;
}

export interface ChallengeListItem extends Challenge {
	// The top of the leaderboard — "leader" is the ruling character here.
	best: ChallengeLeaderboardEntry | null;
}

export interface ChallengeDetailResponse {
	challenge: Challenge;
	leaderboard: ChallengeLeaderboardEntry[];
	// Null for anonymous viewers.
	viewer: {
		// Creator or site admin — what the edit/delete affordances key on.
		can_manage: boolean;
		runs: ChallengeLeaderboardEntry[];
	} | null;
}

// The `meta` part of POST /v1/challenges (CreateChallengeSchema).
export interface CreateChallengeMeta {
	title: string;
	description?: string;
	duration_days?: number;
	objectives: Objective[];
	criteria: Criterion[];
}

export type PatchChallengeBody = Partial<CreateChallengeMeta>;

export interface GameChallengeLink {
	number: number;
	title: string;
	score_turn: number;
	rank: number;
}

export interface GameTournamentLink {
	tournament: {
		tournament_id: string;
		slug: string;
		name: string;
		status: TournamentStatus;
	};
	match: {
		match_id: string;
		phase: TournamentPhase;
		division: Division | null;
		round_number: number;
		map_script: string | null;
		status: "pending" | "complete" | "forfeit" | "bye";
		slot_a_id: string;
		slot_b_id: string | null;
		winner_slot_id: string | null;
		// Server-resolved display labels (claiming user's display name, stored
		// name fallback for unclaimed slots).
		slot_a_display_name: string | null;
		slot_b_display_name: string | null;
	};
}
