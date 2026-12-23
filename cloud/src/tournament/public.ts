// Public-shaped tournament handlers — open to anyone, including anonymous
// callers (no session). They don't gate on per-tournament roles; reads are
// rate-limited per IP via enforceTournamentViewRateLimit. Setup-phase
// tournaments stay admin-only unless signups_open=1 (see setupGateHides).

import { buildAvatarUrl } from "../auth";
import {
	assemblePublicGameCards,
	publicGameCardSelectSql,
	type PublicGameCardRow,
} from "../games";
import { displayNameSql } from "../identity";
import {
	sessionFromRequest,
	type SessionData,
	type SessionEnv,
} from "../session";
import { cloudCorsHeaders, errorResponse, jsonResponse } from "../util";
import { enforceReadRateLimit, type ReadBudget } from "../read-budget";
import { logError } from "../log";
import { isTournamentAdmin } from "./authz";
import {
	inheritedMatchIdsBySlot,
	loadAdminRoster,
	loadDiscordConfig,
	loadHasPredictions,
	loadMatchInTournament,
	loadMatches,
	loadRounds,
	loadSlots,
	loadTournamentByIdOrSlug,
	MapConfigError,
	MATCH_COLUMNS_M,
	matchRowToRef,
	parseLinks,
	parseMapPool,
	parseParts,
	slotAvatarUrl,
	slotDisplayName,
	slotRowToRef,
	slotTimezone,
	tournamentConfig,
	USER_MATCHES_WHERE,
	type AdminRosterRow,
	type MatchPart,
	type MatchRow,
	type RoundRow,
	type SlotRow,
	type TournamentEnv,
	type TournamentRow,
} from "./data";
import {
	tournamentLinkViewPerHour,
	tournamentListViewPerHour,
	tournamentViewPerHour,
} from "./limits";
import { championshipRoundMatchCount } from "./bracket";
import {
	autoChampionshipSeedOrder,
	computeStandings,
	rankStandings,
	type RankedStanding,
} from "./standings";
import {
	computeCasterLeaderboard,
	computePlayerPicks,
	type PickSummary,
} from "./stats";
import { CURRENT_PARSER_VERSION } from "../schemas/game";
import { buildChartBundle, chunk, CHUNK_SIZE } from "../stats/aggregate";
import { deferPutCached, getCached } from "../stats/cache";
import type { StatsPayload } from "../stats/cache";
import { resolveTournamentCorpus } from "../stats/resolve";
import type { ChartBundleCore, RecordsBundle } from "../stats/types";
import { getVideosCached } from "../video/cache";
import {
	dedupeById,
	fetchYouTubePlaylistVideos,
	fetchYouTubePlaylistVideosViaApi,
	parseYouTubePlaylistUrl,
} from "../video/youtube";
import {
	byPublishedDesc,
	type PlaylistVideo,
	type Video,
} from "../video/types";
import {
	attributeVideos,
	groupIntoParts,
	type ArchiveMatchInput,
	type TimedVideo,
} from "./video-archive";
import type { EventsEnv } from "../d1";

export interface TournamentPublicEnv
	extends TournamentEnv, SessionEnv, EventsEnv {
	ALLOWED_ORIGINS: string;
	// Per-IP hourly ceilings on the three read budgets. Optional: unset falls
	// back to the constant of the same name (see tournamentViewPerHour /
	// tournamentListViewPerHour / tournamentLinkViewPerHour). Vars rather than
	// bare consts so any of them can be retuned mid-event without a redeploy.
	TOURNAMENT_VIEW_PER_HOUR?: string;
	TOURNAMENT_LIST_VIEW_PER_HOUR?: string;
	TOURNAMENT_LINK_VIEW_PER_HOUR?: string;
	// Optional YouTube Data API key. When set, the Videos tab enumerates the
	// whole playlist (so its search can reach every video); when unset, it falls
	// back to the free RSS feed's most-recent entries. Same secret the channel
	// resolver uses.
	YOUTUBE_API_KEY?: string;
}

const LIST_LIMIT_MAX = 100;
const LIST_LIMIT_DEFAULT = 20;

const VIEW_BUDGET: ReadBudget = {
	eventType: "tournament_view",
	message: "Tournament view rate limit exceeded",
	code: "RATE_LIMIT_TOURNAMENT_VIEW",
};

const LIST_BUDGET: ReadBudget = {
	eventType: "tournament_list_view",
	message: "Tournament list rate limit exceeded",
	code: "RATE_LIMIT_TOURNAMENT_LIST",
};

const LINK_BUDGET: ReadBudget = {
	eventType: "tournament_link_view",
	message: "Tournament link rate limit exceeded",
	code: "RATE_LIMIT_TOURNAMENT_LINK",
};

// The tournament pages' budget (TOURNAMENT_VIEW_PER_HOUR). Retunable mid-event
// via the env var.
function enforceTournamentViewRateLimit(
	env: TournamentPublicEnv,
	request: Request,
	cors: Record<string, string>,
): Promise<Response | null> {
	return enforceReadRateLimit(
		env,
		request,
		cors,
		VIEW_BUDGET,
		tournamentViewPerHour(env),
	);
}

// The tournament list read's own budget, separate from the pages' one. With a
// shared budget, heavy use of the /tournaments index would make
// /tournaments/[slug] start refusing. See TOURNAMENT_LIST_VIEW_PER_HOUR.
function enforceTournamentListRateLimit(
	env: TournamentPublicEnv,
	request: Request,
	cors: Record<string, string>,
): Promise<Response | null> {
	return enforceReadRateLimit(
		env,
		request,
		cors,
		LIST_BUDGET,
		tournamentListViewPerHour(env),
	);
}

// The game→tournament link read's own budget. Separate from the pages' one
// because /games/[id] traffic is a different population from /tournaments/*
// traffic — see TOURNAMENT_LINK_VIEW_PER_HOUR. Retunable mid-event via its own
// env var, on the same lever as the view ceiling.
function enforceTournamentLinkRateLimit(
	env: TournamentPublicEnv,
	request: Request,
	cors: Record<string, string>,
): Promise<Response | null> {
	return enforceReadRateLimit(
		env,
		request,
		cors,
		LINK_BUDGET,
		tournamentLinkViewPerHour(env),
	);
}

// Public-read leniency for the map_pool column: render the tournament even when
// its JSON is corrupted rather than failing a public page (admins see the
// breakage via round generation; the admin write paths still reject it with
// MAP_CONFIG_INVALID). Shared so that public reads returning the pool's
// entries, such as the tournament detail read, can't drift on the fallback.
function parseMapPoolLenient(
	t: TournamentRow,
): ReturnType<typeof parseMapPool> {
	try {
		return parseMapPool(t);
	} catch (e) {
		if (!(e instanceof MapConfigError)) throw e;
		return [];
	}
}

export async function handleTournamentList(
	request: Request,
	env: TournamentPublicEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const session = await sessionFromRequest(env, request);
	const rl = await enforceTournamentListRateLimit(env, request, cors);
	if (rl) return rl;
	const url = new URL(request.url);
	const status = url.searchParams.get("status");
	const limit = clampInt(
		url.searchParams.get("limit"),
		LIST_LIMIT_DEFAULT,
		1,
		LIST_LIMIT_MAX,
	);
	const offset = clampInt(url.searchParams.get("offset"), 0, 0, 10_000);

	const allowedStatus = new Set(["setup", "swiss", "championship", "complete"]);
	const filter = status && allowedStatus.has(status) ? status : null;

	// Setup-phase tournaments are admin-only. A LEFT JOIN against
	// tournament_admins for the current viewer turns the visibility check
	// into a SQL predicate. Binding NULL when there's no session causes
	// `ta.user_id = ?` to never match (NULL comparisons are unknown), so
	// anonymous callers naturally see only non-setup rows.
	const viewerId = session?.data.user_id ?? null;

	const params: unknown[] = [viewerId];
	// Setup-phase tournaments are visible to:
	//   1. admins of that tournament (ta.user_id IS NOT NULL), or
	//   2. anyone, when the admin has opened signups (t.signups_open = 1).
	// All non-setup statuses are always publicly visible.
	let whereSetup =
		"(t.status != 'setup' OR ta.user_id IS NOT NULL OR t.signups_open = 1)";
	if (filter) {
		whereSetup += " AND t.status = ?";
		params.push(filter);
	}
	params.push(limit, offset);

	const stmt = env.SHARE_DB.prepare(
		`SELECT t.tournament_id, t.slug, t.name, t.status, t.signups_open,
		        t.created_at, t.updated_at,
		        t.swiss_wins_to_advance, t.swiss_losses_to_eliminate,
		        t.swiss_max_rounds, t.map_pool
		 FROM tournaments t
		 LEFT JOIN tournament_admins ta
		   ON ta.tournament_id = t.tournament_id AND ta.user_id = ?
		 WHERE ${whereSetup}
		 ORDER BY t.created_at DESC LIMIT ? OFFSET ?`,
	).bind(...params);

	const res = await stmt.all<{
		tournament_id: string;
		slug: string;
		name: string;
		status: string;
		signups_open: number;
		created_at: string;
		updated_at: string;
		swiss_wins_to_advance: number;
		swiss_losses_to_eliminate: number;
		swiss_max_rounds: number;
		map_pool: string;
	}>();

	const baseRows = res.results ?? [];
	const ids = baseRows.map((r) => r.tournament_id);
	const aggregates = await loadListAggregates(env, ids);

	// Normalize SQLite's INTEGER 0/1 to a boolean for the JSON response so
	// the frontend can treat it as a plain bool. Map pool size is derived
	// from the JSON column at the worker so the client doesn't have to
	// re-parse it just to count entries.
	const tournaments = baseRows.map((t) => {
		let mapPoolSize = 0;
		try {
			const parsed = JSON.parse(t.map_pool);
			if (Array.isArray(parsed)) mapPoolSize = parsed.length;
		} catch {
			// Tournament with corrupt JSON shows zero — same leniency the
			// detail handler applies to map_pool.
		}
		const slotCounts = aggregates.slotCounts.get(t.tournament_id) ?? {
			swiss: 0,
			championship: 0,
		};
		// Player count reflects the phase the tournament is currently in:
		//   - championship/complete → bracket size
		//   - setup/swiss → signed-up swiss roster
		const playerCount =
			t.status === "championship" || t.status === "complete"
				? slotCounts.championship || slotCounts.swiss
				: slotCounts.swiss;
		return {
			tournament_id: t.tournament_id,
			slug: t.slug,
			name: t.name,
			status: t.status,
			signups_open: t.signups_open === 1,
			created_at: t.created_at,
			updated_at: t.updated_at,
			swiss_wins_to_advance: t.swiss_wins_to_advance,
			swiss_losses_to_eliminate: t.swiss_losses_to_eliminate,
			swiss_max_rounds: t.swiss_max_rounds,
			map_pool_size: mapPoolSize,
			player_count: playerCount,
			active_round: aggregates.activeRounds.get(t.tournament_id) ?? null,
			champion: aggregates.champions.get(t.tournament_id) ?? null,
		};
	});

	return jsonResponse({ tournaments, limit, offset }, 200, cors);
}

interface RoundProgress {
	round_number: number;
	matches_total: number;
	matches_reported: number;
}

interface ListAggregates {
	slotCounts: Map<string, { swiss: number; championship: number }>;
	activeRounds: Map<string, RoundProgress>;
	champions: Map<string, { display_name: string; avatar_url: string | null }>;
}

// The championship's active round on the list card: the lowest round that is
// not fully decided, out of the matches it will hold. A later round fills in
// as its pairs are decided (issue #488), so its rows alone would read "Round
// 2, 0 / 1 reported" while most of round 1 is still pending. Round 1 is
// created whole, so its row count sets the bracket's shape.
function championshipActiveRound(
	rounds: readonly RoundProgress[],
): RoundProgress | null {
	const byNumber = new Map(rounds.map((r) => [r.round_number, r]));
	const round1Count = byNumber.get(1)?.matches_total ?? 0;
	for (let n = 1; championshipRoundMatchCount(round1Count, n) >= 1; n++) {
		const expected = championshipRoundMatchCount(round1Count, n);
		const reported = byNumber.get(n)?.matches_reported ?? 0;
		if (reported < expected) {
			return {
				round_number: n,
				matches_total: expected,
				matches_reported: reported,
			};
		}
	}
	return null;
}

// Fan out batched aggregates for the listed tournaments. Bounded by
// LIST_LIMIT_MAX (100) so the IN (...) expansions stay safe; each query
// hits an existing index on tournament_id. Issued in parallel since none
// of them depend on each other.
async function loadListAggregates(
	env: TournamentPublicEnv,
	ids: string[],
): Promise<ListAggregates> {
	if (ids.length === 0) {
		return {
			slotCounts: new Map(),
			activeRounds: new Map(),
			champions: new Map(),
		};
	}
	const placeholders = ids.map(() => "?").join(",");

	const [slotsRes, roundsRes, championsRes] = await Promise.all([
		env.SHARE_DB.prepare(
			`SELECT tournament_id, phase, COUNT(*) AS count
			 FROM tournament_slots
			 WHERE tournament_id IN (${placeholders})
			 GROUP BY tournament_id, phase`,
		)
			.bind(...ids)
			.all<{ tournament_id: string; phase: string; count: number }>(),
		// Match progress per round of the tournament's current phase (whatever
		// phase its status names). For swiss a round aggregates across
		// divisions A+B; the client renders a single counter rather than
		// separate per-division progress. The active round is picked below.
		env.SHARE_DB.prepare(
			`SELECT r.tournament_id,
			        t.status,
			        r.round_number,
			        COUNT(m.match_id) AS matches_total,
			        SUM(CASE WHEN m.status != 'pending' THEN 1 ELSE 0 END) AS matches_reported
			 FROM tournament_rounds r
			 JOIN tournaments t ON t.tournament_id = r.tournament_id
			 LEFT JOIN tournament_matches m ON m.round_id = r.round_id
			 WHERE r.tournament_id IN (${placeholders})
			   AND t.status IN ('swiss','championship')
			   AND r.phase = t.status
			 GROUP BY r.tournament_id, r.round_number`,
		)
			.bind(...ids)
			.all<{
				tournament_id: string;
				status: string;
				round_number: number;
				matches_total: number;
				matches_reported: number | null;
			}>(),
		// Champion = the winner of the final championship match (the round
		// with the highest round_number where status='complete' and exactly
		// one match exists). Joining through tournament_slots → users picks
		// up the Discord display_name + avatar for the card. Slots whose
		// user_id is still null (admin-set but unclaimed) fall back to the
		// stored discord_username and have no avatar. avatar_url is built in
		// JS from (discord_id, avatar_hash) since the column isn't stored.
		env.SHARE_DB.prepare(
			`SELECT r.tournament_id,
			        COALESCE(${displayNameSql("u")}, s.discord_username) AS display_name,
			        u.discord_id,
			        u.avatar_hash
			 FROM tournament_rounds r
			 JOIN tournaments t ON t.tournament_id = r.tournament_id
			 JOIN tournament_matches m ON m.round_id = r.round_id
			   AND m.winner_slot_id IS NOT NULL
			 JOIN tournament_slots s ON s.slot_id = m.winner_slot_id
			 LEFT JOIN users u ON u.user_id = s.user_id
			 WHERE r.tournament_id IN (${placeholders})
			   AND t.status = 'complete'
			   AND r.phase = 'championship'
			   AND r.round_number = (
			     SELECT MAX(round_number) FROM tournament_rounds r2
			     WHERE r2.tournament_id = r.tournament_id AND r2.phase = 'championship'
			   )`,
		)
			.bind(...ids)
			.all<{
				tournament_id: string;
				display_name: string | null;
				discord_id: string | null;
				avatar_hash: string | null;
			}>(),
	]);

	const slotCounts = new Map<string, { swiss: number; championship: number }>();
	for (const row of slotsRes.results ?? []) {
		const entry = slotCounts.get(row.tournament_id) ?? {
			swiss: 0,
			championship: 0,
		};
		if (row.phase === "swiss") entry.swiss = row.count;
		else if (row.phase === "championship") entry.championship = row.count;
		slotCounts.set(row.tournament_id, entry);
	}

	// The active round: for swiss the highest-numbered round, for the
	// championship championshipActiveRound's pick.
	const progressByTournament = new Map<
		string,
		{ status: string; rounds: RoundProgress[] }
	>();
	for (const row of roundsRes.results ?? []) {
		const entry = progressByTournament.get(row.tournament_id) ?? {
			status: row.status,
			rounds: [],
		};
		entry.rounds.push({
			round_number: row.round_number,
			matches_total: row.matches_total ?? 0,
			matches_reported: row.matches_reported ?? 0,
		});
		progressByTournament.set(row.tournament_id, entry);
	}
	const activeRounds = new Map<string, RoundProgress>();
	for (const [tournamentId, { status, rounds }] of progressByTournament) {
		const active =
			status === "championship"
				? championshipActiveRound(rounds)
				: rounds.reduce((a, b) => (b.round_number > a.round_number ? b : a));
		if (active) activeRounds.set(tournamentId, active);
	}

	const champions = new Map<
		string,
		{ display_name: string; avatar_url: string | null }
	>();
	for (const row of championsRes.results ?? []) {
		if (!row.display_name) continue;
		// Build the avatar URL only when we have a Discord ID (i.e., the
		// winner's slot has been claimed by a logged-in user). Unclaimed
		// slots fall back to the stored discord_username with no avatar.
		const avatar_url = row.discord_id
			? buildAvatarUrl(row.discord_id, row.avatar_hash)
			: null;
		champions.set(row.tournament_id, {
			display_name: row.display_name,
			avatar_url,
		});
	}

	return { slotCounts, activeRounds, champions };
}

// Setup-phase tournaments are admin-only by default, but also visible to
// anyone once the admin opens signups — that's the whole point of the toggle.
// True when that gate applies at all, which is the only case where the
// viewer's admin role decides whether a read answers 404.
function setupGated(tournament: TournamentRow): boolean {
	return tournament.status === "setup" && tournament.signups_open !== 1;
}

interface ViewerTournament {
	session: { token: string; data: SessionData } | null;
	tournament: TournamentRow;
}

// The 404 for a tournament that doesn't exist, and for one the setup gate hides
// from the viewer. One response for both, so a hidden tournament's existence
// doesn't leak. The admin handlers, the export, and the signup and withdraw
// handlers answer it too.
export function tournamentNotFound(cors: Record<string, string>): Response {
	return errorResponse(
		"Tournament not found",
		404,
		cors,
		"TOURNAMENT_NOT_FOUND",
	);
}

// The preamble every per-tournament read runs: session, rate limit, row, and a
// 404 for a missing row. Returns the session and the row, or a Response to
// return as-is (429 over the view limit, 404 when missing) — the same
// short-circuit idiom enforceTournamentViewRateLimit uses. A change to the rate
// limit lands here once and covers every per-tournament read. The 404 is
// tournamentNotFound, the response the setup gate answers too.
//
// The detail and the page read call it directly: their body says whether the
// viewer administers the tournament, so each resolves isTournamentAdmin in the
// same wave as its own loads and applies the setup gate on that one answer.
// Every other read goes through loadViewableTournament, which adds the setup
// gate.
//
// The identifier is the id *or* the slug: this load is unconditional on every
// one of those reads, so resolving both forms costs nothing and is what lets a
// caller fetch a tournament and its sub-resources in one wave rather than
// resolving the slug first (loadTournamentByIdOrSlug, data.ts). The budget is
// unchanged — the rate limit here still charges one `tournament_view` slot per
// read, which is the posture read-budget.ts settled on.
async function loadTournamentForViewer(
	env: TournamentPublicEnv,
	request: Request,
	idOrSlug: string,
	cors: Record<string, string>,
): Promise<ViewerTournament | Response> {
	const session = await sessionFromRequest(env, request);
	const rl = await enforceTournamentViewRateLimit(env, request, cors);
	if (rl) return rl;
	const tournament = await loadTournamentByIdOrSlug(env, idOrSlug);
	if (!tournament) {
		return tournamentNotFound(cors);
	}
	return { session, tournament };
}

// The detail body. `slots` is every slot row of the tournament (loadSlots), so
// the slot counts and the viewer's own slot are read off rows the page read
// loads anyway for standings and the bracket, rather than queried apart.
function buildTournamentDetail(
	tournament: TournamentRow,
	slots: SlotRow[],
	adminRoster: AdminRosterRow[],
	viewerUserId: string | null,
	is_viewer_admin: boolean,
	has_predictions: boolean,
	has_discord_config: boolean,
) {
	// The per-phase totals, and the per-division swiss counts for the signup
	// modal's "Division A (5 players)" hint.
	const counts: Record<string, number> = {};
	const swissByDivision: { A: number; B: number } = { A: 0, B: 0 };
	for (const s of slots) {
		counts[s.phase] = (counts[s.phase] ?? 0) + 1;
		if (s.phase === "swiss" && (s.division === "A" || s.division === "B")) {
			swissByDivision[s.division] += 1;
		}
	}
	// Viewer's swiss slot in this tournament (if any). Drives the "you're
	// signed up — Division A" strip on the detail page and the Sign up /
	// Withdraw button choice. Null when there's no session.
	const vs =
		viewerUserId === null
			? undefined
			: slots.find((s) => s.phase === "swiss" && s.user_id === viewerUserId);
	const viewer_slot =
		vs && (vs.division === "A" || vs.division === "B") && vs.swiss_seed != null
			? {
					slot_id: vs.slot_id,
					division: vs.division,
					swiss_seed: vs.swiss_seed,
				}
			: null;
	const adminList = adminRoster.map((r) => ({
		display_name: r.display_name,
		avatar_url: buildAvatarUrl(r.discord_id, r.avatar_hash),
	}));
	const owner = adminList[0] ?? null;
	const admins = adminList.slice(1);

	const map_pool = parseMapPoolLenient(tournament);
	// Links parse leniently (never throws), so no try/catch needed.
	const links = parseLinks(tournament);
	return {
		tournament_id: tournament.tournament_id,
		slug: tournament.slug,
		name: tournament.name,
		description: tournament.description,
		status: tournament.status,
		division_a_name: tournament.division_a_name,
		division_b_name: tournament.division_b_name,
		swiss_wins_to_advance: tournament.swiss_wins_to_advance,
		swiss_losses_to_eliminate: tournament.swiss_losses_to_eliminate,
		swiss_max_rounds: tournament.swiss_max_rounds,
		map_pool,
		links,
		slot_counts: {
			swiss: counts["swiss"] ?? 0,
			championship: counts["championship"] ?? 0,
			swiss_by_division: swissByDivision,
		},
		signups_open: tournament.signups_open === 1,
		signup_question: tournament.signup_question,
		// Whether the signup form asks the registrant for their timezone.
		// Public — it describes the form every viewer may be about to fill
		// in, the same way signup_question does.
		collect_timezone: tournament.collect_timezone === 1,
		// The raw admin-set playlist URL (public — it drives a public tab).
		// Null hides the Videos tab; the videos themselves come from the
		// separate /videos read.
		youtube_playlist_url: tournament.youtube_playlist_url,
		// Whether any championship prediction exists (loadHasPredictions).
		// Public: the Predictions tab shows on a complete tournament only when
		// there is a leaderboard to open.
		has_predictions,
		viewer_slot,
		// Lets the frontend show observer-upload affordances without a second
		// round-trip. False for anonymous viewers.
		is_viewer_admin,
		// Whether the Discord bot posts for this tournament. Only an admin can
		// use the answer, so only an admin is told.
		has_discord_config: is_viewer_admin && has_discord_config,
		// Whether the viewer is the tournament's creator. Combined with the
		// global is_admin flag on the frontend's user object, this gates the
		// in-app delete button (the server delete handler authorizes the same
		// creator-or-site-admin pair independently).
		is_viewer_creator:
			viewerUserId != null && viewerUserId === tournament.created_by_user_id,
		owner,
		admins,
		starts_at: tournament.starts_at,
		completed_at: tournament.completed_at,
		created_at: tournament.created_at,
		updated_at: tournament.updated_at,
	};
}

export async function handleTournamentDetail(
	idOrSlug: string,
	request: Request,
	env: TournamentPublicEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const loaded = await loadTournamentForViewer(env, request, idOrSlug, cors);
	if (loaded instanceof Response) return loaded;
	const { session, tournament } = loaded;
	// session is null for anonymous viewers (public reads), so
	// isTournamentAdmin resolves false for them.
	const [is_viewer_admin, slots, adminRoster, hasPredictions, discordConfig] =
		await Promise.all([
			isTournamentAdmin(env, session?.data ?? null, tournament.tournament_id),
			loadSlots(env, tournament.tournament_id),
			loadAdminRoster(env, tournament.tournament_id),
			loadHasPredictions(env, tournament.tournament_id),
			loadDiscordConfig(env, tournament.tournament_id),
		]);
	if (setupGated(tournament) && !is_viewer_admin) {
		return tournamentNotFound(cors);
	}
	return jsonResponse(
		buildTournamentDetail(
			tournament,
			slots,
			adminRoster,
			session?.data.user_id ?? null,
			is_viewer_admin,
			hasPredictions,
			discordConfig !== null,
		),
		200,
		cors,
	);
}

// GET /v1/tournaments/:id/page — what a tournament page loads, in one read: the
// detail, the standings, the bracket and the unfiltered match list, each the
// body its own endpoint returns to the same viewer. The tournament layout, the
// home page's featured tournament and the upload page each make this one read
// instead of one per part, so the session read, the rate-limit count and the
// tournament row run once per page, and a page load is one `tournament_view`
// charge.
//
// One URL with no parameter choosing parts, so every caller asks for the same
// response (issue #364).
//
// Two waves after the preamble: the admin check with every load that keys off
// the tournament alone, then the lookups that key off the matches. The bracket
// and the match list serialize from one set of match rows and lookups.
export async function handleTournamentPage(
	idOrSlug: string,
	request: Request,
	env: TournamentPublicEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const loaded = await loadTournamentForViewer(env, request, idOrSlug, cors);
	if (loaded instanceof Response) return loaded;
	const { session, tournament } = loaded;
	const tournamentId = tournament.tournament_id;
	const [
		isViewerAdmin,
		slots,
		rounds,
		matchesWithRound,
		adminRoster,
		hasPredictions,
		discordConfig,
	] = await Promise.all([
		isTournamentAdmin(env, session?.data ?? null, tournamentId),
		loadSlots(env, tournamentId),
		loadRounds(env, tournamentId),
		loadMatchesWithRound(env, tournamentId),
		loadAdminRoster(env, tournamentId),
		loadHasPredictions(env, tournamentId),
		loadDiscordConfig(env, tournamentId),
	]);
	if (setupGated(tournament) && !isViewerAdmin) {
		return tournamentNotFound(cors);
	}

	// The rows loadMatches returns, in its order: both reads share the WHERE
	// and the ORDER BY.
	const matches = matchesWithRound.map(({ match }) => match);
	const { partsByMatchId, turnsByGame, identityByUserId, summaryByGamePlayer } =
		await loadMatchLookups(env, matches);
	const handleBySlotId = adminSlotIdentities(isViewerAdmin, slots);

	return jsonResponse(
		{
			tournament: buildTournamentDetail(
				tournament,
				slots,
				adminRoster,
				session?.data.user_id ?? null,
				isViewerAdmin,
				hasPredictions,
				discordConfig !== null,
			),
			standings: buildStandingsResponse(
				tournament,
				slots,
				matchesWithRound,
				isViewerAdmin,
			),
			bracket: buildBracket(
				tournament,
				slots,
				rounds,
				matches,
				partsByMatchId,
				turnsByGame,
				identityByUserId,
				summaryByGamePlayer,
				handleBySlotId,
				isViewerAdmin,
			),
			matches: serializeMatchList(
				matchesWithRound,
				partsByMatchId,
				identityByUserId,
				summaryByGamePlayer,
				handleBySlotId,
			),
		},
		200,
		cors,
	);
}

// GET /v1/tournaments/:id/video-archive — public. The tournament's playlist
// videos, attributed to matches and grouped match → part → angle (see
// video-archive.ts). Same view gate + rate-limit as the other per-tournament
// reads. The playlist itself is the same KV-cached (SWR) read the home feed
// makes; the attribution and grouping run per request on top of it.
export async function handleTournamentVideoArchive(
	idOrSlug: string,
	request: Request,
	env: TournamentPublicEnv,
	ctx: ExecutionContext,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const loaded = await loadViewableTournament(env, request, idOrSlug, cors);
	if (loaded instanceof Response) return loaded;
	const { tournament } = loaded;
	const parsed = tournament.youtube_playlist_url
		? parseYouTubePlaylistUrl(tournament.youtube_playlist_url)
		: null;
	if (!parsed)
		return jsonResponse(
			{ source: "none", matches: [], unattributed: [] },
			200,
			cors,
		);
	// Where the videos came from, so the tab can say the true thing when a list
	// is empty or unpriced: "api" is the keyed Data API read (whole playlist,
	// runtimes, air times); "feed" is the keyless RSS fallback (recent entries
	// only, no runtimes, VOD dates). Without this the three empty states —
	// no playlist, no key, no footage — are the same empty array.
	const source: "api" | "feed" = env.YOUTUBE_API_KEY ? "api" : "feed";

	const [videos, matchesWithRound] = await Promise.all([
		getPlaylistVideosCached(env, parsed.playlistId, ctx),
		loadMatchesWithRound(env, tournament.tournament_id),
	]);
	// Byes were never played, so they can claim nothing and contribute no roster
	// entry that a title could match against.
	const playable = matchesWithRound.filter(
		({ match }) => match.status !== "bye",
	);
	const playableRows = playable.map(({ match }) => match);
	const slotIds = new Set<string>();
	for (const { match } of playable) {
		slotIds.add(match.slot_a_id);
		if (match.slot_b_id) slotIds.add(match.slot_b_id);
	}
	// The uploaders key off the videos and the rest off the playable matches,
	// so all of them run as one wave. The identities and the live seat-holders
	// are both halves of the occupant rule: the snapshot identities for decided
	// matches, the live seat-holders for pending ones. handleUserTournaments
	// makes the same two reads in the same shapes. Here matchOccupant picks
	// between them.
	const [usersByChannel, lookups, liveBySlotId] = await Promise.all([
		loadPlaylistUploaders(env, videos),
		loadMatchLookups(env, playableRows),
		loadLiveSlotIdentities(env, [...slotIds]),
	]);
	const { partsByMatchId, turnsByGame, identityByUserId, summaryByGamePlayer } =
		lookups;
	const attributed = attributePlaylistVideos(videos, usersByChannel);
	const inputs: ArchiveMatchInput[] = playable.map(({ match }) => {
		const a = matchOccupant(match, "a", identityByUserId, liveBySlotId);
		const b = matchOccupant(match, "b", identityByUserId, liveBySlotId);
		const parts = partsByMatchId.get(match.match_id) ?? [];
		return {
			match_id: match.match_id,
			players: [a.name, b.name],
			playerUserIds: [a.userId, b.userId],
			// Who is on record as having filmed it. Admin-entered, so it answers
			// "was this a cast?" outright where the title and channel name can
			// only be guessed at — see classifyAngle.
			casterUserIds: parts.flatMap((p) =>
				p.casters
					.map((c) => c.user_id)
					.filter((id): id is string => id != null),
			),
			scheduledAt: parts.map((p) => p.scheduled_at),
			streamUrls: parts.flatMap((p) => p.streams.map((st) => st.url)),
		};
	});

	// Every video goes in, priced or not: attribution reads the title, and a
	// broadcast still running (null runtime) is the one video the tab must show.
	const timed: TimedVideo[] = attributed.map((v) => ({
		video: v,
		channel:
			"display_name" in v
				? v.display_name
				: "uploader_name" in v
					? v.uploader_name
					: "",
		uploaderUserId: "user_id" in v ? v.user_id : null,
		aired: v.published_at,
		seconds: v.duration_seconds,
	}));
	const { byMatch, unattributed } = attributeVideos(timed, inputs);

	const inputById = new Map(inputs.map((i) => [i.match_id, i]));
	const body = playable
		.map(({ match, round }) => {
			const input = inputById.get(match.match_id);
			const mine = byMatch.get(match.match_id) ?? [];
			const { parts, gaps } = groupIntoParts(
				mine,
				input?.players ?? [null, null],
				input?.playerUserIds ?? [null, null],
				input?.scheduledAt ?? [],
				input?.casterUserIds ?? [],
			);
			return {
				match_id: match.match_id,
				match_number: match.match_number,
				round_number: round.round_number,
				phase: round.phase,
				division: round.division,
				status: match.status,
				slot_a_id: match.slot_a_id,
				slot_b_id: match.slot_b_id,
				slot_a_display_name: input?.players[0] ?? null,
				slot_b_display_name: input?.players[1] ?? null,
				// The same read serializeMatch makes, so a crest here matches the one
				// the matches table draws for the same match.
				slot_a_nation:
					sideSummary(match, "a", summaryByGamePlayer)?.nation ?? null,
				slot_b_nation:
					sideSummary(match, "b", summaryByGamePlayer)?.nation ?? null,
				winner_slot_id: match.winner_slot_id,
				map_script: match.map_script,
				total_turns: match.game_id
					? (turnsByGame.get(match.game_id) ?? null)
					: null,
				parts,
				gaps,
			};
		})
		// A decided match with no footage still belongs here — that is a gap in
		// the archive, and dropping it would make it indistinguishable from a
		// match that never happened. A pending match nobody filmed is simply not
		// news. (Byes were filtered above.)
		.filter((m) => m.parts.length > 0 || m.status !== "pending")
		.sort((x, y) => (x.match_number ?? 0) - (y.match_number ?? 0));

	return jsonResponse(
		{
			source,
			matches: body,
			unattributed: unattributed.map((v) => v.video),
		},
		200,
		cors,
	);
}

// One playlist's videos through the SWR cache, keyed `playlist:<id>` under the
// youtube platform. The per-tournament tab and the cross-tournament home feed
// both read through here, so they share one KV entry per playlist rather than
// warming two — and can't drift on which source (Data API vs RSS) they use.
function getPlaylistVideosCached(
	env: TournamentPublicEnv,
	playlistId: string,
	ctx: ExecutionContext,
): Promise<PlaylistVideo[]> {
	const apiKey = env.YOUTUBE_API_KEY;
	return getVideosCached(
		env,
		"youtube",
		`playlist:${playlistId}`,
		() =>
			apiKey
				? fetchYouTubePlaylistVideosViaApi(playlistId, apiKey)
				: fetchYouTubePlaylistVideos(playlistId),
		ctx,
	);
}

// A playlist video as the videos reads return it: the normalized video plus
// whichever uploader attribution resolved. Mirrors the frontend's
// TournamentVideo union.
type AttributedVideo =
	| Video
	| (Video & PlaylistUploader)
	| (Video & { uploader_name: string; uploader_url: string });

// Attribute each video's uploader. A channel a Per-Ankh user has linked (via
// user_video_channels) renders with that user's Discord identity — the same
// shape as the home creator feed; unmatched uploaders fall back to the raw
// YouTube channel name + URL (no avatar, no profile link); a feed entry with no
// author at all carries no attribution. Shared by every playlist read so the
// three-way discrimination has one definition.
function attributePlaylistVideos(
	videos: PlaylistVideo[],
	usersByChannel: Map<string, PlaylistUploader>,
): AttributedVideo[] {
	return videos.map((v) => {
		const base: Video = {
			id: v.id,
			duration_seconds: v.duration_seconds,
			title: v.title,
			url: v.url,
			thumbnail_url: v.thumbnail_url,
			published_at: v.published_at,
			platform: v.platform,
		};
		const user = v.uploader_channel_id
			? usersByChannel.get(v.uploader_channel_id)
			: undefined;
		if (user) return { ...base, ...user };
		if (v.uploader_channel_id && v.uploader_name) {
			return {
				...base,
				uploader_name: v.uploader_name,
				uploader_url: `https://www.youtube.com/channel/${v.uploader_channel_id}`,
			};
		}
		return base;
	});
}

interface PlaylistUploader {
	user_id: string;
	display_name: string;
	// The uploader's profile slug, null when they have none. Bare, matching
	// the home creator feed's author shape this one mirrors.
	slug: string | null;
	avatar_url: string;
}

// Map each distinct uploading channel in a playlist to the Per-Ankh user who
// linked it (user_video_channels), so matched uploads get Discord identity.
// Channels no user has linked are simply absent from the map. A full playlist
// enumerates up to MAX_PLAYLIST_VIDEOS videos and so up to that many distinct
// channels, past D1's 100-param cap, so the lookup is chunked like the other
// IN (…) reads here (chunk/CHUNK_SIZE). Each distinct channel sits in exactly
// one chunk, so the earliest-linker dedup below stays correct across chunks.
async function loadPlaylistUploaders(
	env: TournamentPublicEnv,
	videos: PlaylistVideo[],
): Promise<Map<string, PlaylistUploader>> {
	const channelIds = [
		...new Set(
			videos
				.map((v) => v.uploader_channel_id)
				// != null drops both null and undefined — a cache entry written before
				// the uploader fields existed has no channel id on its videos, and
				// binding undefined to D1 throws.
				.filter((id): id is string => id != null),
		),
	];
	const map = new Map<string, PlaylistUploader>();
	if (channelIds.length === 0) return map;
	for (const ids of chunk(channelIds, CHUNK_SIZE)) {
		const res = await env.SHARE_DB.prepare(
			`SELECT c.channel_id, c.user_id,
			        ${displayNameSql("u")} AS display_name,
			        u.slug, u.discord_id, u.avatar_hash
			 FROM user_video_channels c
			 JOIN users u ON u.user_id = c.user_id
			 WHERE c.platform = 'youtube'
			   AND c.channel_id IN (${ids.map(() => "?").join(",")})
			 -- channel_id isn't unique (the table's PK is (user_id, platform)), so two
			 -- users can each link the same channel. Order deterministically so the
			 -- earliest linker wins the attribution rather than an arbitrary row.
			 ORDER BY c.created_at, c.user_id`,
		)
			.bind(...ids)
			.all<{
				channel_id: string;
				user_id: string;
				display_name: string;
				slug: string | null;
				discord_id: string;
				avatar_hash: string | null;
			}>();
		for (const row of res.results ?? []) {
			// First (earliest-linked) row for a channel wins; skip later duplicates.
			if (map.has(row.channel_id)) continue;
			map.set(row.channel_id, {
				user_id: row.user_id,
				display_name: row.display_name,
				slug: row.slug,
				avatar_url: buildAvatarUrl(row.discord_id, row.avatar_hash),
			});
		}
	}
	return map;
}

// --- Cross-tournament home feed -------------------------------------------
//
// The home page's video strip is one merged list: the creator feed
// (GET /v1/creator-videos — the newest uploads across every user's linked
// channels) interleaved with this one, the newest uploads across every
// tournament's admin-set playlist. Each endpoint owns its own half; the page
// does the interleave.
//
// Which tournaments contribute is read from D1 on every request (mirroring
// buildCreatorFeed's channel read), so a newly-set playlist shows up without an
// invalidation step. Only the expensive part is cached — each playlist's videos,
// in the same KV entry that tournament's own Videos tab reads — so a home
// request costs one D1 read plus a handful of mostly-warm KV reads, never a live
// YouTube fetch per playlist.

// Display cap — the home strip's twelve cards, matching the creator feed's
// MAX_CREATOR_FEED_VIDEOS. Capping each source at the strip size is enough: the
// newest twelve of the two merged are always among each source's own newest
// twelve. Move this with the other two caps or the strip starves.
const MAX_TOURNAMENT_FEED_VIDEOS = 12;

// Merge per-playlist lists into the home feed: newest-first across every
// tournament, one entry per video, capped. Pure — the D1 read and the playlist
// fetches live in buildTournamentFeed.
//
// Deliberately unfiltered, where the creator feed drops uploads whose titles
// don't name Old World (mergeCreatorFeed): a playlist is curated by that
// tournament's own admins for that tournament, so every entry is on-topic by
// construction — and a match VOD ("R3: Alice vs Bob") rarely spells the game
// out, so that filter would empty this half of the strip.
//
// The dedupe is across playlists: two tournaments can list the same video (a
// season recap sitting on both), and two entries sharing a platform+id crash the
// strip's keyed {#each} with each_key_duplicate. Duplicates *within* one
// playlist are already collapsed by the fetch.
export function mergeTournamentFeed(
	perPlaylist: PlaylistVideo[][],
	cap = MAX_TOURNAMENT_FEED_VIDEOS,
): PlaylistVideo[] {
	return dedupeById(perPlaylist.flat().sort(byPublishedDesc)).slice(0, cap);
}

// Assemble the feed: every visible tournament's playlist, each playlist's videos
// (per-playlist KV cache, SWR), merged/capped, then attributed. Runs on the
// request path (see handleTournamentVideosFeed).
async function buildTournamentFeed(
	env: TournamentPublicEnv,
	ctx: ExecutionContext,
): Promise<AttributedVideo[]> {
	// Viewer-independent visibility, deliberately narrower than the tournaments
	// list's: there a setup-phase tournament is also visible to its own admins,
	// but this response is shared-cacheable at the edge, so it may only carry
	// what every viewer may see — anything past setup, plus setup tournaments
	// whose signups are open.
	const rows = await env.SHARE_DB.prepare(
		`SELECT youtube_playlist_url FROM tournaments
		 WHERE youtube_playlist_url IS NOT NULL
		   AND (status != 'setup' OR signups_open = 1)`,
	).all<{ youtube_playlist_url: string }>();

	// Distinct playlist ids: two tournaments pointing at one playlist would
	// otherwise fetch and merge it twice. A stored URL that no longer parses
	// contributes nothing, exactly as on the per-tournament tab.
	const playlistIds = [
		...new Set(
			(rows.results ?? [])
				.map((r) => parseYouTubePlaylistUrl(r.youtube_playlist_url)?.playlistId)
				.filter((id): id is string => id != null),
		),
	];

	const perPlaylist = await Promise.all(
		playlistIds.map((id) => getPlaylistVideosCached(env, id, ctx)),
	);
	// Merge first, attribute second: the uploader lookup then covers only the
	// videos that ship rather than every video on every playlist.
	const merged = mergeTournamentFeed(perPlaylist);
	const usersByChannel = await loadPlaylistUploaders(env, merged);
	return attributePlaylistVideos(merged, usersByChannel);
}

// GET /v1/tournament-videos — public. The cross-tournament home feed (see
// above). No auth and no per-tournament view gate: it reads only publicly
// visible tournaments' admin-set playlists — the same public YouTube data those
// tournaments' Videos tabs already serve to anyone.
//
// Deliberately outside the tournament_view rate-limit budget, unlike the
// per-tournament reads: every home page load would otherwise spend a slot (and
// write an audit row) for a strip nobody navigated to. The edge cache below is
// what bounds the load here, as it is for the creator feed.
export async function handleTournamentVideosFeed(
	request: Request,
	env: TournamentPublicEnv,
	ctx: ExecutionContext,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	// Best-effort, mirroring handleCreatorVideos and the home load's own catch: a
	// D1 hiccup empties this half of the strip rather than 500-ing the page.
	// Per-playlist fetch failures already swallow to [] (getVideosCached).
	let videos: AttributedVideo[] = [];
	let failed = false;
	try {
		videos = await buildTournamentFeed(env, ctx);
	} catch (e) {
		logError("tournament_feed_fetch_failed", e);
		failed = true;
	}
	// Same caching as the creator feed: 60s at the edge so repeated home hits
	// don't re-run the D1 read + KV fan-out, no browser cache so an admin who
	// just set a playlist waits out that shared 60s on reload rather than a
	// browser TTL — within a minute, not immediately, now that `s-maxage` is
	// live (channels.ts). Vary: Origin because the CORS headers are
	// origin-specific and the response is shared-cacheable. And
	// `private, no-store` when the read failed, so one failure is not stored
	// and served to every visitor for 60s (handleCreatorVideos, channels.ts,
	// has the full reasoning).
	return new Response(JSON.stringify({ videos }), {
		status: 200,
		headers: {
			"Content-Type": "application/json",
			"Cache-Control": failed
				? "private, no-store"
				: "public, max-age=0, s-maxage=60",
			...cors,
			Vary: "Origin",
		},
	});
}

// Setup-phase tournaments are admin-only by default — every public read
// endpoint that exposes setup data (standings, bracket, rounds, matches,
// match detail) returns 404 (not 403) to non-admins so we don't leak the
// tournament's existence.
//
// Exception: when signups_open=1, the tournament is visible to everyone
// (the whole point of the toggle). The companion endpoints return
// effectively-empty payloads in setup (no rounds → no standings → no
// matches), and they gate on the detail's predicate (setupGated), so a
// tournament the detail serves is one they serve too.
//
// Callers pass the session they already resolved so the lookup is done
// once per request.
async function setupGateHides(
	env: TournamentPublicEnv,
	session: { token: string; data: SessionData } | null,
	tournament: TournamentRow,
): Promise<boolean> {
	if (!setupGated(tournament)) return false;
	const isAdmin = await isTournamentAdmin(
		env,
		session?.data ?? null,
		tournament.tournament_id,
	);
	return !isAdmin;
}

// loadTournamentForViewer plus the setup gate: the preamble of every
// per-tournament read whose body does not say whether the viewer administers
// the tournament — standings, bracket, rounds, matches, match detail, the
// stats endpoints, the video archive and the predictions read (predictions.ts).
// A setup-hidden tournament answers the same 404 as a missing one.
export async function loadViewableTournament(
	env: TournamentPublicEnv,
	request: Request,
	idOrSlug: string,
	cors: Record<string, string>,
): Promise<ViewerTournament | Response> {
	const loaded = await loadTournamentForViewer(env, request, idOrSlug, cors);
	if (loaded instanceof Response) return loaded;
	if (await setupGateHides(env, loaded.session, loaded.tournament)) {
		return tournamentNotFound(cors);
	}
	return loaded;
}

export async function handleTournamentStandings(
	idOrSlug: string,
	request: Request,
	env: TournamentPublicEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const loaded = await loadViewableTournament(env, request, idOrSlug, cors);
	if (loaded instanceof Response) return loaded;
	const { session, tournament } = loaded;
	// Signup answers are admin-only — they're collected for the admin's
	// scheduling use, not for public display alongside the standings.
	const viewerIsAdmin = await isTournamentAdmin(
		env,
		session?.data ?? null,
		tournament.tournament_id,
	);
	const body = await computeStandingsResponse(env, tournament, viewerIsAdmin);
	return jsonResponse(body, 200, cors);
}

export async function computeStandingsResponse(
	env: TournamentEnv,
	tournament: TournamentRow,
	viewerIsAdmin: boolean,
) {
	const [slotRows, matchRowsAll] = await Promise.all([
		loadSlots(env, tournament.tournament_id),
		loadMatchesWithRound(env, tournament.tournament_id),
	]);
	return buildStandingsResponse(
		tournament,
		slotRows,
		matchRowsAll,
		viewerIsAdmin,
	);
}

// The standings body over rows the caller loaded: every slot row and every
// match with its round. Split from the load so the page read builds it from the
// same rows it builds the detail, the bracket and the match list from.
function buildStandingsResponse(
	tournament: TournamentRow,
	slotRows: SlotRow[],
	matchRowsAll: MatchWithRound[],
	viewerIsAdmin: boolean,
) {
	const config = tournamentConfig(tournament);

	const swissSlots = slotRows.filter((s) => s.phase === "swiss");
	const swissMatches = matchRowsAll.filter((m) => m.round.phase === "swiss");
	const swissMatchRefs = swissMatches.map((m) =>
		matchRowToRef(m.match, m.round),
	);
	const slotIdentity = new Map<
		string,
		{
			display_name: string | null;
			user_id: string | null;
			slug: string | null;
			avatar_url: string | null;
			swiss_seed: number | null;
			division: "A" | "B" | null;
			signup_answer: string | null;
			timezone: string | null;
			slot_timezone: string | null;
			discord_username: string | null;
		}
	>();
	for (const s of swissSlots) {
		slotIdentity.set(s.slot_id, {
			display_name: slotDisplayName(s),
			user_id: s.user_id,
			// Bare `slug` — a standings row is user-shaped and carries no
			// tournament slug of its own (Decision 1, #186).
			slug: s.user_slug,
			avatar_url: slotAvatarUrl(s),
			swiss_seed: s.swiss_seed,
			division: s.division,
			// Admin-only — omitted for non-admin viewers so signup answers don't
			// leak into the public standings payload.
			signup_answer: viewerIsAdmin ? s.signup_answer : null,
			// The occupant's scheduling zone, already resolved account-first by
			// slotTimezone. Admin-only for the reason signup_answer is, with one
			// of its own: a zone is a coarse location signal, so it sits in the
			// same lane rather than beside the public standings row.
			timezone: viewerIsAdmin ? slotTimezone(s) : null,
			// The seat's own column, unresolved — what the admin zone editor
			// seeds from and writes back. Same admin-only lane as `timezone`.
			// It differs from `timezone` exactly when the occupant's account
			// zone is outranking it, which is the one thing the editor has to
			// be able to say out loud.
			slot_timezone: viewerIsAdmin ? s.timezone : null,
			// Admin-only — the raw Discord handle is storage-level (claim
			// matching, pre-link). Exposed only to admins so the slots panel /
			// standings pencil can seed the occupant editor with the real handle
			// rather than the display name (which would unlink the slot on save).
			discord_username: viewerIsAdmin ? s.discord_username : null,
		});
	}

	const byDivision: Record<
		"A" | "B",
		Array<
			RankedStanding & {
				display_name: string | null;
				user_id: string | null;
				slug: string | null;
				avatar_url: string | null;
				swiss_seed: number | null;
				signup_answer: string | null;
				timezone: string | null;
				slot_timezone: string | null;
				discord_username: string | null;
			}
		>
	> = {
		A: [],
		B: [],
	};
	for (const division of ["A", "B"] as const) {
		const divSlots = swissSlots
			.filter((s) => s.division === division)
			.map(slotRowToRef);
		const divMatches = swissMatchRefs.filter((m) => m.division === division);
		const standings = computeStandings(divSlots, divMatches, config);
		const ranked = rankStandings(standings, divMatches);
		const enriched = ranked.map((r) => {
			const id = slotIdentity.get(r.slot_id) ?? {
				display_name: null,
				user_id: null,
				slug: null,
				avatar_url: null,
				swiss_seed: null,
				division: null,
				signup_answer: null,
				timezone: null,
				slot_timezone: null,
				discord_username: null,
			};
			// Strip `division` — division grouping is communicated by the
			// containing key in the response, not by a per-row field. The
			// combined_qualifier_ranking attaches division per row separately.
			const { division: _div, ...identity } = id;
			void _div;
			return { ...r, ...identity };
		});
		// Within a rank group, sort by swiss_seed asc for stable display
		// order. The rank itself isn't changed — this is purely cosmetic so
		// admin slot tables (and public standings during setup, when
		// everyone shares rank 1) show a consistent ordering.
		enriched.sort((a, b) => {
			if (a.rank !== b.rank) return a.rank - b.rank;
			return (a.swiss_seed ?? 0) - (b.swiss_seed ?? 0);
		});
		byDivision[division] = enriched;
	}

	// Combined qualifier preview: only meaningful from swiss-phase onward.
	// For setup-phase tournaments there are no matches yet, so the cascade
	// is degenerate. Skip the field entirely until status='swiss'.
	let combined_qualifier_ranking:
		| Array<{
				slot_id: string;
				rank: number;
				wins: number;
				losses: number;
				status: "active" | "advanced" | "eliminated";
				h2h: number;
				buchholz_cut1: number;
				opponents_buchholz: number;
				cumulative: number;
				division: "A" | "B" | null;
				display_name: string | null;
				avatar_url: string | null;
				swiss_seed: number | null;
				withdrawn: boolean;
				auto_seed: number | null;
		  }>
		| undefined = undefined;
	if (tournament.status !== "setup") {
		const allSwissSlotRefs = swissSlots.map(slotRowToRef);
		const standings = computeStandings(
			allSwissSlotRefs,
			swissMatchRefs,
			config,
		);
		const ranked = rankStandings(standings, swissMatchRefs);
		// The seed each qualifier gets if the admin confirms the transition
		// without an override. Computed here by the same function the
		// transition runs, so the preview can't drift from the result.
		const autoSeedBySlot = new Map(
			autoChampionshipSeedOrder(
				ranked,
				swissMatchRefs,
				config,
				inheritedMatchIdsBySlot(
					swissSlots,
					swissMatches.map((m) => m.match),
				),
			).map((slotId, i) => [slotId, i + 1]),
		);
		combined_qualifier_ranking = ranked.map((r) => {
			const id = slotIdentity.get(r.slot_id);
			return {
				slot_id: r.slot_id,
				rank: r.rank,
				wins: r.wins,
				losses: r.losses,
				status: r.status,
				h2h: r.h2h,
				buchholz_cut1: r.buchholz_cut1,
				opponents_buchholz: r.opponents_buchholz,
				cumulative: r.cumulative,
				division: id?.division ?? null,
				display_name: id?.display_name ?? null,
				avatar_url: id?.avatar_url ?? null,
				swiss_seed: id?.swiss_seed ?? null,
				withdrawn: r.withdrawn,
				auto_seed: autoSeedBySlot.get(r.slot_id) ?? null,
			};
		});
	}

	return {
		tournament_id: tournament.tournament_id,
		divisions: {
			A: { name: tournament.division_a_name, standings: byDivision.A },
			B: { name: tournament.division_b_name, standings: byDivision.B },
		},
		combined_qualifier_ranking,
	};
}

// Plane A competition stats: the standings block (reused verbatim from
// computeStandingsResponse, so the /stats page needs one Plane-A fetch) plus the
// caster leaderboard. viewerIsAdmin=false always — the admin-only standings
// fields (signup_answer, discord_username) are for the standings-page editors,
// and charts never render them, so the stats payload always uses the public
// shape. The caster leaderboard does its own match load: computeStandingsResponse
// loads matches internally, and the duplicate load is accepted for v1 (small
// table, same cost class as the uncached /standings read).
async function computeCompetitionStats(
	env: TournamentEnv,
	tournament: TournamentRow,
) {
	// Standings and the raw match rows are independent; the core lookups key
	// off the matches. Two parallel stages, with each match's parts JSON parsed
	// once and shared between identity collection and the caster tally.
	const [standings, matches] = await Promise.all([
		computeStandingsResponse(env, tournament, false),
		loadMatches(env, tournament.tournament_id),
	]);
	const { partsByMatchId, identityByUserId, summaryByGamePlayer } =
		await loadMatchCoreLookups(env, matches);
	const caster_leaderboard = computeCasterLeaderboard(
		matches,
		identityByUserId,
		Date.now(),
		partsByMatchId,
	);

	// slot_id → standings rank, so the picks rows read in the same order as the
	// standings chart. Both divisions plus the combined ranking; the first entry
	// for a slot wins (combined and per-division agree on rank per slot).
	const rankBySlotId = new Map<string, number>();
	const addRank = (slotId: string, rank: number) => {
		if (!rankBySlotId.has(slotId)) rankBySlotId.set(slotId, rank);
	};
	for (const r of standings.combined_qualifier_ranking ?? [])
		addRank(r.slot_id, r.rank);
	for (const r of standings.divisions.A.standings) addRank(r.slot_id, r.rank);
	for (const r of standings.divisions.B.standings) addRank(r.slot_id, r.rank);

	const player_picks = computePlayerPicks(
		matches,
		summaryByGamePlayer,
		identityByUserId,
		rankBySlotId,
	);
	return { standings, caster_leaderboard, player_picks };
}

// GET /v1/tournaments/:id/stats — Plane A competition shape. Same preamble and
// gates as /standings; uncached in v1 (cost ≈ the already-uncached /standings
// read, scaling with matches not games).
export async function handleTournamentStats(
	idOrSlug: string,
	request: Request,
	env: TournamentPublicEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const loaded = await loadViewableTournament(env, request, idOrSlug, cors);
	if (loaded instanceof Response) return loaded;
	const { tournament } = loaded;
	const body = await computeCompetitionStats(env, tournament);
	return jsonResponse(body, 200, cors);
}

// Plane B1 over the tournament's completed-match saves, in two payloads at two
// endpoints: the ChartBundleCore and the record boards. One preamble, because
// the viewability gate, the budget and the cache key are the same question for
// both — and a miss on either builds both (one pass over the corpus) and writes
// both, so opening the Records tab costs a KV read rather than a second
// aggregation.
//
// Cached (KV, keyed on tournament_id + updated_at); pinned to
// CURRENT_PARSER_VERSION like handleUserStats. The "humans" focal widens the
// aggregator to every human player.
async function handleTournamentGamesPayload(
	idOrSlug: string,
	request: Request,
	env: TournamentPublicEnv,
	ctx: ExecutionContext,
	payload: StatsPayload,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const loaded = await loadViewableTournament(env, request, idOrSlug, cors);
	if (loaded instanceof Response) return loaded;
	const { tournament } = loaded;

	const cacheKey = {
		kind: "tournament" as const,
		tournament_id: tournament.tournament_id,
		updated_at: tournament.updated_at,
		parser_version: CURRENT_PARSER_VERSION,
	};
	const cached = await getCached<ChartBundleCore | RecordsBundle>(
		env,
		cacheKey,
		payload,
	);
	if (cached) {
		return jsonResponse(
			cached as unknown as Record<string, unknown>,
			200,
			cors,
		);
	}

	const corpus = await resolveTournamentCorpus(env, tournament.tournament_id);
	const built = await buildChartBundle(
		env,
		corpus,
		CURRENT_PARSER_VERSION,
		"humans",
	);
	deferPutCached(env, cacheKey, built, ctx);
	const body = payload === "records" ? built.records : built.bundle;
	return jsonResponse(body as unknown as Record<string, unknown>, 200, cors);
}

// GET /v1/tournaments/:id/stats/games — the chart bundle over the tournament's
// games.
export function handleTournamentGamesStats(
	idOrSlug: string,
	request: Request,
	env: TournamentPublicEnv,
	ctx: ExecutionContext,
): Promise<Response> {
	return handleTournamentGamesPayload(idOrSlug, request, env, ctx, "bundle");
}

// GET /v1/tournaments/:id/stats/records — the same games' record boards, off
// the bundle so the tournament stats page only pays for them when the Records
// tab opens.
export function handleTournamentGamesRecords(
	idOrSlug: string,
	request: Request,
	env: TournamentPublicEnv,
	ctx: ExecutionContext,
): Promise<Response> {
	return handleTournamentGamesPayload(idOrSlug, request, env, ctx, "records");
}

export async function handleTournamentBracket(
	idOrSlug: string,
	request: Request,
	env: TournamentPublicEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const loaded = await loadViewableTournament(env, request, idOrSlug, cors);
	if (loaded instanceof Response) return loaded;
	const { session, tournament } = loaded;

	// Two parallel stages, the shape computeCompetitionStats uses. The three
	// loads below depend only on the tournament. The turn counts, identities
	// and player summaries all key off the matches.
	const [slots, rounds, matches] = await Promise.all([
		loadSlots(env, tournament.tournament_id),
		loadRounds(env, tournament.tournament_id),
		loadMatches(env, tournament.tournament_id),
	]);

	const { partsByMatchId, turnsByGame, identityByUserId, summaryByGamePlayer } =
		await loadMatchLookups(env, matches);
	const viewerIsAdmin = await isTournamentAdmin(
		env,
		session?.data ?? null,
		tournament.tournament_id,
	);
	const handleBySlotId = adminSlotIdentities(viewerIsAdmin, slots);

	return jsonResponse(
		buildBracket(
			tournament,
			slots,
			rounds,
			matches,
			partsByMatchId,
			turnsByGame,
			identityByUserId,
			summaryByGamePlayer,
			handleBySlotId,
			viewerIsAdmin,
		),
		200,
		cors,
	);
}

// What every read that serializes or tallies matches reads off them: each
// match's parts, parsed once, and the identities and pick summaries of the
// players and casters in them. Loaded in one wave. The match list, the match
// detail, the competition stats and a player's tournaments read build from
// these.
interface MatchCoreLookups {
	partsByMatchId: Map<string, MatchPart[]>;
	identityByUserId: Map<string, UserIdentity>;
	summaryByGamePlayer: Map<string, PickSummary>;
}

async function loadMatchCoreLookups(
	env: TournamentEnv,
	matches: MatchRow[],
): Promise<MatchCoreLookups> {
	const partsByMatchId = new Map(
		matches.map((m) => [m.match_id, parseParts(m)]),
	);
	const [identityByUserId, summaryByGamePlayer] = await Promise.all([
		loadUserIdentitiesForMatches(env, matches, partsByMatchId),
		loadPlayerSummaryFieldsForMatches(env, matches),
	]);
	return { partsByMatchId, identityByUserId, summaryByGamePlayer };
}

// The core lookups plus the linked games' turn counts, in the same wave. The
// bracket read, the page read and the video archive build from these.
interface MatchLookups extends MatchCoreLookups {
	turnsByGame: Map<string, number>;
}

async function loadMatchLookups(
	env: TournamentPublicEnv,
	matches: MatchRow[],
): Promise<MatchLookups> {
	const [core, turnsByGame] = await Promise.all([
		loadMatchCoreLookups(env, matches),
		loadTurnsForMatches(env, matches),
	]);
	return { ...core, turnsByGame };
}

// The bracket body over rows the caller loaded: every slot, round and match of
// the tournament, of which it keeps the championship's. turnsByGame holds
// linked-game turn counts for matches that have a reported game. The
// complete-tournament header renders "won the final … in N turns" off the
// championship final's count.
function buildBracket(
	tournament: TournamentRow,
	slots: SlotRow[],
	rounds: RoundRow[],
	matches: MatchRow[],
	partsByMatchId: Map<string, MatchPart[]>,
	turnsByGame: Map<string, number>,
	identityByUserId: Map<string, UserIdentity>,
	summaryByGamePlayer: Map<string, PickSummary>,
	handleBySlotId: Map<string, AdminSlotIdentity>,
	viewerIsAdmin: boolean,
) {
	const champSlots = slots.filter((s) => s.phase === "championship");
	const champRounds = rounds.filter((r) => r.phase === "championship");
	// The Swiss seat each championship slot was seeded from (source_slot_id,
	// migration 0065). The transition copies the occupant onto the new row but
	// not the seat's zone or signup answer, so the scheduling DM reads those
	// off the Swiss row, which `slots` already holds.
	const slotById = new Map(slots.map((s) => [s.slot_id, s]));
	const matchesByRound = new Map<string, MatchRow[]>();
	for (const m of matches) {
		const list = matchesByRound.get(m.round_id) ?? [];
		list.push(m);
		matchesByRound.set(m.round_id, list);
	}
	return {
		tournament_id: tournament.tournament_id,
		slots: champSlots.map((s) => {
			const swissSeat =
				s.source_slot_id != null ? slotById.get(s.source_slot_id) : undefined;
			return {
				slot_id: s.slot_id,
				championship_seed: s.championship_seed,
				display_name: slotDisplayName(s),
				user_id: s.user_id,
				// Bare `slug` — a bracket slot is user-shaped; the tournament's own
				// slug is the URL that addressed this read (Decision 1, #186).
				slug: s.user_slug,
				avatar_url: slotAvatarUrl(s),
				// The admin-only scheduling zone the standings rows carry, with
				// the Swiss seat's zone as one more rung after this slot's own.
				// A pre-0065 slot has no source_slot_id and stops at slotTimezone.
				timezone: viewerIsAdmin
					? (slotTimezone(s) ?? swissSeat?.timezone ?? null)
					: null,
				// Admin-only, like the standings rows' signup_answer. The DM
				// falls back to it when no zone resolves.
				signup_answer: viewerIsAdmin
					? (s.signup_answer ?? swissSeat?.signup_answer ?? null)
					: null,
			};
		}),
		rounds: champRounds.map((r) => ({
			round_id: r.round_id,
			round_number: r.round_number,
			status: r.status,
			matches: (matchesByRound.get(r.round_id) ?? []).map((m) => ({
				...serializeMatch(
					m,
					identityByUserId,
					summaryByGamePlayer,
					handleBySlotId,
					partsByMatchId.get(m.match_id),
				),
				total_turns: m.game_id ? (turnsByGame.get(m.game_id) ?? null) : null,
				// The match's place in its round. A later round fills in as its
				// pairs are decided, so the client places each match by this
				// rather than by its position in the list.
				match_index: m.match_index,
			})),
		})),
	};
}

export async function handleTournamentRounds(
	idOrSlug: string,
	request: Request,
	env: TournamentPublicEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const loaded = await loadViewableTournament(env, request, idOrSlug, cors);
	if (loaded instanceof Response) return loaded;
	const { tournament } = loaded;
	const rounds = await loadRounds(env, tournament.tournament_id);
	return jsonResponse(
		{ tournament_id: tournament.tournament_id, rounds },
		200,
		cors,
	);
}

export async function handleTournamentMatches(
	idOrSlug: string,
	request: Request,
	env: TournamentPublicEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const loaded = await loadViewableTournament(env, request, idOrSlug, cors);
	if (loaded instanceof Response) return loaded;
	const { session, tournament } = loaded;
	const url = new URL(request.url);
	const roundId = url.searchParams.get("round_id");
	const phase = url.searchParams.get("phase");
	const division = url.searchParams.get("division");
	const slotId = url.searchParams.get("slot_id");
	// Match status, for a caller that wants the schedule rather than the record.
	// `?status=pending` narrows the most: a tournament mid-Swiss is mostly
	// decided matches, and a decided match carries the heaviest `parts` of all
	// (every sitting it took, plus its casters and streams). No frontend load
	// sends it; whether the per-resource reads stay is open in issue #364.
	// Unvalidated like the four above — an unknown value filters to nothing
	// rather than 400s.
	const status = url.searchParams.get("status");

	const matchesWithRound = await loadMatchesWithRound(
		env,
		tournament.tournament_id,
	);
	const filtered = matchesWithRound.filter(({ match, round }) => {
		if (roundId && round.round_id !== roundId) return false;
		if (phase && round.phase !== phase) return false;
		if (division && round.division !== division) return false;
		if (slotId && match.slot_a_id !== slotId && match.slot_b_id !== slotId)
			return false;
		if (status && match.status !== status) return false;
		return true;
	});

	const { partsByMatchId, identityByUserId, summaryByGamePlayer } =
		await loadMatchCoreLookups(
			env,
			filtered.map(({ match }) => match),
		);
	const viewerIsAdmin = await isTournamentAdmin(
		env,
		session?.data ?? null,
		tournament.tournament_id,
	);
	const handleBySlotId = await loadAdminSlotIdentities(
		env,
		viewerIsAdmin,
		tournament.tournament_id,
	);

	return jsonResponse(
		{
			tournament_id: tournament.tournament_id,
			matches: serializeMatchList(
				filtered,
				partsByMatchId,
				identityByUserId,
				summaryByGamePlayer,
				handleBySlotId,
			),
		},
		200,
		cors,
	);
}

// The match list's rows: each match serialized with its round's context.
function serializeMatchList(
	rows: MatchWithRound[],
	partsByMatchId: Map<string, MatchPart[]>,
	identityByUserId: Map<string, UserIdentity>,
	summaryByGamePlayer: Map<string, PickSummary>,
	handleBySlotId: Map<string, AdminSlotIdentity>,
) {
	return rows.map(({ match, round }) => ({
		...serializeMatch(
			match,
			identityByUserId,
			summaryByGamePlayer,
			handleBySlotId,
			partsByMatchId.get(match.match_id),
		),
		round_id: round.round_id,
		round_number: round.round_number,
		phase: round.phase,
		division: round.division,
	}));
}

export async function handleTournamentMatchDetail(
	idOrSlug: string,
	matchId: string,
	request: Request,
	env: TournamentPublicEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const loaded = await loadViewableTournament(env, request, idOrSlug, cors);
	if (loaded instanceof Response) return loaded;
	const { session, tournament } = loaded;
	const scoped = await loadMatchInTournament(
		env,
		matchId,
		tournament.tournament_id,
	);
	if (!scoped) {
		return errorResponse("Match not found", 404, cors, "MATCH_NOT_FOUND");
	}
	const { match, round } = scoped;
	const { partsByMatchId, identityByUserId, summaryByGamePlayer } =
		await loadMatchCoreLookups(env, [match]);
	const viewerIsAdmin = await isTournamentAdmin(
		env,
		session?.data ?? null,
		tournament.tournament_id,
	);
	const handleBySlotId = await loadAdminSlotIdentities(
		env,
		viewerIsAdmin,
		tournament.tournament_id,
	);
	return jsonResponse(
		{
			...serializeMatch(
				match,
				identityByUserId,
				summaryByGamePlayer,
				handleBySlotId,
				partsByMatchId.get(match.match_id),
			),
			round_id: round.round_id,
			round_number: round.round_number,
			phase: round.phase,
			division: round.division,
			tournament_id: tournament.tournament_id,
		},
		200,
		cors,
	);
}

// GET /v1/tournaments/:idOrSlug/latest-game — the game linked to the
// tournament's most recently reported completed match, with that match. The
// band at the top of /games, for example, shows it for the featured
// tournament.
//
// A match with no reported_at sorts after every match that has one. Issue #526
// covers the paths that leave it empty.
//
// `is_public = 1` on the game, because the band shows the game to everyone.
// A linked game is not always public, so the read checks the flag. Linking
// an upload makes it public (linkTournamentMatch). Not every write of a
// match's game_id does, and the owner can make the game private afterwards.
//
// `latest` is null when the tournament has no completed match with a public
// linked game. `map_version` is the game's `updated_at`, the version the
// band's map picture URL carries ($lib/map-picture).
export async function handleTournamentLatestGame(
	idOrSlug: string,
	request: Request,
	env: TournamentPublicEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const loaded = await loadViewableTournament(env, request, idOrSlug, cors);
	if (loaded instanceof Response) return loaded;
	const { tournament } = loaded;

	const row = await env.SHARE_DB.prepare(
		`SELECT ${MATCH_WITH_ROUND_COLUMNS}
		 FROM tournament_matches m
		 JOIN tournament_rounds r ON r.round_id = m.round_id
		 JOIN games g ON g.game_id = m.game_id
		 WHERE r.tournament_id = ? AND m.status = 'complete' AND g.is_public = 1
		 ORDER BY m.reported_at IS NULL, m.reported_at DESC, m.created_at DESC
		 LIMIT 1`,
	)
		.bind(tournament.tournament_id)
		.first<MatchWithRoundRow>();
	if (!row || row.game_id === null) {
		return jsonResponse({ latest: null }, 200, cors);
	}
	const scoped = splitMatchWithRound(row);

	const [lookups, gameRows] = await Promise.all([
		loadMatchCoreLookups(env, [scoped.match]),
		env.SHARE_DB.prepare(
			`${publicGameCardSelectSql(["g.updated_at"])} WHERE g.game_id = ?`,
		)
			.bind(row.game_id)
			.all<PublicGameCardRow & { updated_at: string }>(),
	]);
	// Empty only when the game was deleted between the two reads.
	const cardRows = gameRows.results ?? [];
	if (cardRows.length === 0) return jsonResponse({ latest: null }, 200, cors);
	const [game] = await assemblePublicGameCards(env.SHARE_DB, cardRows);
	// No admin handles: this read serves everyone the same body.
	const [match] = serializeMatchList(
		[scoped],
		lookups.partsByMatchId,
		lookups.identityByUserId,
		lookups.summaryByGamePlayer,
		new Map(),
	);
	return jsonResponse(
		{
			latest: {
				tournament: {
					slug: tournament.slug,
					name: tournament.name,
					division_a_name: tournament.division_a_name,
					division_b_name: tournament.division_b_name,
				},
				match,
				game,
				map_version: cardRows[0].updated_at,
			},
		},
		200,
		cors,
	);
}

// ----------------------------------------------------------------------
// GET /v1/users/:user_id/tournaments — one player's whole tournament record.
//
// Backs the Tournaments tab on the player profile (issue #154), which is
// match-shaped rather than save-shaped: a match links exactly one save, so half
// of a player's tournament games are in their opponent's library (and an admin
// observer upload is in neither), pending matches have no save at all, and a
// cast isn't a game. Two sections in one lazy fetch (the Videos-tab precedent),
// with `tournaments` carrying the compact per-tournament context the shared
// match table needs.
//
// Public: tournament reads already are, tournament-linked saves are forced
// public by linkTournamentMatch, and the caster leaderboard already credits
// casters publicly — owner-only would hide what a visitor can reach from the
// tournament side anyway.
// ----------------------------------------------------------------------

// Per-player caps. Generous: a busy player across a decade of tournaments is
// well under either, and every leg of both queries takes an index
// (idx_matches_slot_a/b_user + idx_slots_user + idx_matches_slot_a/b for the
// matches read, idx_match_casters_user for the casts read).
const USER_MATCHES_LIMIT = 400;
const USER_CASTS_LIMIT = 400;

// Live occupant identity (display label, account, profile slug, avatar) per
// slot_id — the same maps the per-tournament pages build client-side via
// buildSlotMaps(standings, bracket). serializeMatch deliberately leaves slot_a/b_display_name null for
// PENDING matches and lets the render layer fall through to exactly these, and
// pending matches are precisely the tab's "upcoming" rows; a profile tab
// spanning tournaments has no cheap way to fetch standings + bracket per
// tournament, so the endpoint resolves them server-side instead of changing
// serializeMatch's contract. Sides of decided matches are included too:
// harmless (the render layer prefers the report-time snapshot for those) and it
// keeps a legacy match predating migration 0024's snapshot columns from
// rendering as "—".
async function loadLiveSlotIdentities(
	env: TournamentEnv,
	slotIds: string[],
): Promise<Map<string, LiveSlotIdentity>> {
	const out = new Map<string, LiveSlotIdentity>();
	for (const ids of chunk(slotIds, CHUNK_SIZE)) {
		const res = await env.SHARE_DB.prepare(
			`SELECT s.slot_id, s.user_id, s.discord_id, s.discord_username,
			        u.avatar_hash AS user_avatar_hash,
			        ${displayNameSql("u")} AS user_display_name,
			        u.slug AS user_slug
			 FROM tournament_slots s
			 LEFT JOIN users u ON u.user_id = s.user_id
			 WHERE s.slot_id IN (${ids.map(() => "?").join(",")})`,
		)
			.bind(...ids)
			.all<
				Pick<
					SlotRow,
					| "slot_id"
					| "user_id"
					| "discord_id"
					| "discord_username"
					| "user_avatar_hash"
					| "user_display_name"
					| "user_slug"
				>
			>();
		for (const row of res.results ?? []) {
			out.set(row.slot_id, {
				display_name: slotDisplayName(row),
				user_id: row.user_id,
				slug: row.user_slug,
				avatar_url: slotAvatarUrl(row),
			});
		}
	}
	return out;
}

export async function handleUserTournaments(
	userId: string,
	request: Request,
	env: TournamentPublicEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	// Charged against the tournament pages' budget: this is the profile page's
	// Tournaments tab, which draws on the same data and the same D1 tables.
	const rl = await enforceTournamentViewRateLimit(env, request, cors);
	if (rl) return rl;
	const session = await sessionFromRequest(env, request);

	// --- Matches. USER_MATCHES_WHERE is the attribution rule (snapshot for a
	// decided match, live slot per side where the render layer falls through)
	// plus the bye exclusion, shared with the `tournament_participant` flag that
	// gates this tab — see the rationale on the fragment. Four binds of userId.
	const matchRes = await env.SHARE_DB.prepare(
		`SELECT ${MATCH_WITH_ROUND_COLUMNS}
		 FROM tournament_matches m
		 JOIN tournament_rounds r ON r.round_id = m.round_id
		 WHERE ${USER_MATCHES_WHERE}
		 ORDER BY m.created_at DESC
		 LIMIT ?`,
	)
		.bind(userId, userId, userId, userId, USER_MATCHES_LIMIT)
		.all<MatchWithRoundRow>();
	const matchesWithRound = (matchRes.results ?? []).map(splitMatchWithRound);

	// --- Casts. Indexed lookup against the tournament_match_casters join table
	// (migration 0034), which carries LINKED casters only — a free-text caster
	// has no user_id and so can't be attributed to a profile. One row per
	// (match, part) the player appears on: casting is per-sitting, so a player
	// can cast one sitting of a two-sitting match, which is why casts are their
	// own section rather than interleaved with the match rows.
	const castRes = await env.SHARE_DB.prepare(
		`SELECT c.part_id, ${MATCH_WITH_ROUND_COLUMNS}
		 FROM tournament_match_casters c
		 JOIN tournament_matches m ON m.match_id = c.match_id
		 JOIN tournament_rounds r ON r.round_id = m.round_id
		 WHERE c.user_id = ?
		 ORDER BY m.created_at DESC, c.part_id
		 LIMIT ?`,
	)
		.bind(userId, USER_CASTS_LIMIT)
		.all<MatchWithRoundRow & { part_id: string }>();
	const castsWithRound = (castRes.results ?? []).map((row) => ({
		...splitMatchWithRound(row),
		partId: row.part_id,
	}));

	// --- Tournaments referenced by either section. A cast names a tournament the
	// player may hold no slot in, so the index is the union of both rather than
	// the set they play in.
	const tournamentIds = [
		...new Set([
			...matchesWithRound.map(({ round }) => round.tournament_id),
			...castsWithRound.map(({ round }) => round.tournament_id),
		]),
	];
	const tournamentRows: TournamentRow[] = [];
	for (const ids of chunk(tournamentIds, CHUNK_SIZE)) {
		const res = await env.SHARE_DB.prepare(
			`SELECT * FROM tournaments
			 WHERE tournament_id IN (${ids.map(() => "?").join(",")})`,
		)
			.bind(...ids)
			.all<TournamentRow>();
		tournamentRows.push(...(res.results ?? []));
	}
	// The same setup gate every per-tournament public read applies: a setup
	// tournament with signups closed is invisible to non-admins, so a public
	// profile can't name one (with a slug linking to a 404) — the leak class of
	// #110. Per tournament, not one global admin check, since admin rights are
	// per tournament. Belt-and-braces now that both sections are match-derived:
	// rounds only exist from the setup → swiss transition on and status never
	// moves backwards, so a setup tournament reaches neither section. Free when
	// it doesn't fire — setupGateHides short-circuits on status before querying.
	const visible: TournamentRow[] = [];
	for (const t of tournamentRows) {
		if (!(await setupGateHides(env, session, t))) visible.push(t);
	}
	// Newest tournament first, matching the header's my-tournaments list.
	visible.sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
	const visibleIds = new Set(visible.map((t) => t.tournament_id));

	const shownMatches = matchesWithRound.filter(({ round }) =>
		visibleIds.has(round.tournament_id),
	);
	const shownCasts = castsWithRound.filter(({ round }) =>
		visibleIds.has(round.tournament_id),
	);

	// Caster/occupant identity + played nations for every match in either
	// section, batched once across the whole payload.
	const allMatches = [
		...new Map(
			[...shownMatches, ...shownCasts].map(({ match }) => [
				match.match_id,
				match,
			]),
		).values(),
	];
	const slotIds = new Set<string>();
	for (const m of allMatches) {
		slotIds.add(m.slot_a_id);
		if (m.slot_b_id) slotIds.add(m.slot_b_id);
	}
	// Both key off allMatches only, so they run as one wave.
	const [lookups, liveBySlotId] = await Promise.all([
		loadMatchCoreLookups(env, allMatches),
		loadLiveSlotIdentities(env, [...slotIds]),
	]);
	const { partsByMatchId, identityByUserId, summaryByGamePlayer } = lookups;

	// No handleBySlotId argument: the four admin-only slot_a/b_discord_* keys are
	// then absent from the payload rather than present-and-null, so this public
	// endpoint's contract can't be quietly populated later (see serializeMatch).
	const serialize = (match: MatchRow, round: RoundRow) => ({
		...serializeMatch(
			match,
			identityByUserId,
			summaryByGamePlayer,
			undefined,
			partsByMatchId.get(match.match_id),
		),
		tournament_id: round.tournament_id,
		round_id: round.round_id,
		round_number: round.round_number,
		phase: round.phase,
		division: round.division,
	});

	const slotLabels: Record<string, string> = {};
	const slotUserIds: Record<string, string | null> = {};
	const slotSlugs: Record<string, string | null> = {};
	const slotAvatars: Record<string, string | null> = {};
	for (const [slotId, identity] of liveBySlotId) {
		if (identity.display_name !== null)
			slotLabels[slotId] = identity.display_name;
		slotUserIds[slotId] = identity.user_id;
		slotSlugs[slotId] = identity.slug;
		slotAvatars[slotId] = identity.avatar_url;
	}

	return jsonResponse(
		{
			user_id: userId,
			// Index + per-group context: the shared match table reads
			// division_a/b_name and map_pool off this.
			tournaments: visible.map((t) => ({
				tournament_id: t.tournament_id,
				slug: t.slug,
				name: t.name,
				status: t.status,
				// status + signups_open is the pair every tournament surface renders
				// its status chip from (headerStatusMeta), so the tab reuses that
				// rather than inventing a second status vocabulary.
				signups_open: t.signups_open === 1,
				division_a_name: t.division_a_name,
				division_b_name: t.division_b_name,
				map_pool: parseMapPoolLenient(t),
			})),
			matches: shownMatches.map(({ match, round }) => serialize(match, round)),
			// Part-granularity rows: `part_id` names which sitting the player cast.
			casts: shownCasts.map(({ match, round, partId }) => ({
				...serialize(match, round),
				part_id: partId,
			})),
			slot_labels: slotLabels,
			// Exposure-neutral: the same ids already ship on every row here as
			// matches[].slot_a/b_user_id. This map is what lets a PENDING row (whose
			// snapshot columns are null by design) link its opponent's profile.
			slot_user_ids: slotUserIds,
			// Prefixed `slot_slugs`, not `slugs`: this payload's `tournaments[]`
			// each carry a tournament slug, so a bare name would be ambiguous
			// (Decision 1, #186). Same role as slot_user_ids — it's what lets a
			// PENDING row link its opponent at /u/<slug> rather than the id URL.
			slot_slugs: slotSlugs,
			slot_avatars: slotAvatars,
		},
		200,
		cors,
	);
}

// GET /v1/games/:game_id/tournament-link — returns the tournament+match
// pair if the game is linked, or null. Used by the /games/[id] page to
// render the "linked to tournament X" preTabs banner. Public like the rest
// of the tournament read surface.
//
// Metered on its own budget, not the tournament one. This runs on every game
// page render — before it is known whether the game is linked at all — so on
// the shared budget a crawl of /games/[id] exhausts the allowance the
// tournament pages need and 429s them instead (the 2026-08-05 outage).
export async function handleGameTournamentLink(
	gameId: string,
	request: Request,
	env: TournamentPublicEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const rl = await enforceTournamentLinkRateLimit(env, request, cors);
	if (rl) return rl;
	const row = await env.SHARE_DB.prepare(
		`SELECT m.match_id, m.slot_a_id, m.slot_b_id, m.status, m.winner_slot_id,
		        m.map_script,
		        r.round_number, r.phase, r.division,
		        t.tournament_id, t.slug, t.name, t.status AS tournament_status
		 FROM tournament_matches m
		 JOIN tournament_rounds r ON r.round_id = m.round_id
		 JOIN tournaments t ON t.tournament_id = r.tournament_id
		 WHERE m.game_id = ?
		 LIMIT 1`,
	)
		.bind(gameId)
		.first<{
			match_id: string;
			slot_a_id: string;
			slot_b_id: string | null;
			status: string;
			winner_slot_id: string | null;
			map_script: string | null;
			round_number: number;
			phase: string;
			division: string | null;
			tournament_id: string;
			slug: string;
			name: string;
			tournament_status: string;
		}>();
	if (!row) {
		return jsonResponse({ link: null }, 200, cors);
	}
	// Pull slot identity for both slots so the frontend can render names
	// without a second roundtrip. Display-name resolution mirrors
	// slotDisplayName(): the claiming user's display_name, falling back to
	// the stored discord_username for unclaimed slots.
	const slots = await env.SHARE_DB.prepare(
		`SELECT s.slot_id,
		        COALESCE(${displayNameSql("u")}, s.discord_username) AS display_name
		 FROM tournament_slots s
		 LEFT JOIN users u ON u.user_id = s.user_id
		 WHERE s.slot_id = ? OR s.slot_id = ?`,
	)
		.bind(row.slot_a_id, row.slot_b_id ?? row.slot_a_id)
		.all<{ slot_id: string; display_name: string | null }>();
	const displayNameById = new Map<string, string | null>();
	for (const s of slots.results ?? []) {
		displayNameById.set(s.slot_id, s.display_name);
	}
	return jsonResponse(
		{
			link: {
				tournament: {
					tournament_id: row.tournament_id,
					slug: row.slug,
					name: row.name,
					status: row.tournament_status,
				},
				match: {
					match_id: row.match_id,
					phase: row.phase,
					division: row.division,
					round_number: row.round_number,
					map_script: row.map_script,
					status: row.status,
					slot_a_id: row.slot_a_id,
					slot_b_id: row.slot_b_id,
					winner_slot_id: row.winner_slot_id,
					slot_a_display_name: displayNameById.get(row.slot_a_id) ?? null,
					slot_b_display_name: row.slot_b_id
						? (displayNameById.get(row.slot_b_id) ?? null)
						: null,
				},
			},
		},
		200,
		cors,
	);
}

export function serializeMatch(
	m: MatchRow,
	identityByUserId?: Map<string, UserIdentity>,
	summaryByGamePlayer?: Map<string, PickSummary>,
	// Admin-only map slot_id → raw discord handle + numeric id for the LIVE slots
	// (not the frozen snapshot). Populated only for admin viewers: the handle
	// seeds the substitute editor with the real handle (the display name would
	// unlink the slot on save); the discord_id lets the sesh export emit real
	// `<@id>` mentions. Empty/undefined → fields null.
	handleBySlotId?: Map<string, AdminSlotIdentity>,
	// This match's parts, parsed once by the caller and shared with
	// loadUserIdentitiesForMatches, so each parts blob is walked once per request
	// rather than twice. Falls back to parsing here when a caller doesn't pre-parse.
	preParsedParts?: MatchPart[],
) {
	// Name, account, slug and avatar for each side through the one owner of the
	// snapshot-vs-live precedence. No live map is passed: this payload's contract
	// is that all four go null for a pending side and the client fills them from
	// its own live slot-identity maps (see the field comments below).
	const slotA = matchOccupant(m, "a", identityByUserId);
	const slotB = matchOccupant(m, "b", identityByUserId);
	// Scheduled parts (migration 0029). Each part's casters resolve from the
	// same batch identity map as the slots (index 0 is the streamer, the rest
	// co-casters); the stream list passes through as stored (already url-sanitized
	// by parseParts).
	const parts = (preParsedParts ?? parseParts(m)).map((p) => ({
		id: p.id,
		scheduled_at: p.scheduled_at,
		casters: p.casters.map((c) => {
			// Same occupant rule as a match side, through the same owner: a caster
			// who renames shows through here too. Bare `slug`/`avatar_url` — a
			// caster is a user-shaped object — and both null for a free-text
			// caster, who has no account to resolve.
			const occupant = resolvedOccupant(c.user_id, c.name, identityByUserId);
			return {
				user_id: c.user_id,
				name: c.name,
				display_name: occupant.name,
				slug: occupant.slug,
				avatar_url: occupant.avatar_url,
			};
		}),
		streams: p.streams,
	}));
	// Nation + starting-ruler archetype each slot played, resolved via the
	// slot↔player_index mapping (migration 0007) against player_summaries. Null
	// when no save is linked or the index/field is unknown (bye, forfeit,
	// admin-set, legacy match).
	const slotASummary = sideSummary(m, "a", summaryByGamePlayer);
	const slotBSummary = sideSummary(m, "b", summaryByGamePlayer);
	return {
		match_id: m.match_id,
		slot_a_id: m.slot_a_id,
		slot_b_id: m.slot_b_id,
		map_pool_id: m.map_pool_id,
		map_script: m.map_script,
		pick_order_winner_slot_id: m.pick_order_winner_slot_id,
		status: m.status,
		winner_slot_id: m.winner_slot_id,
		game_id: m.game_id,
		reported_by_user_id: m.reported_by_user_id,
		reported_at: m.reported_at,
		notes: m.notes,
		// Display labels resolved live from the snapshot user_id, falling back
		// to the report-time username snapshot for occupants who never claimed
		// an account. Null for pending matches (no snapshot yet) — the client
		// falls through to its live slot-identity maps, same shape as avatars.
		slot_a_display_name: slotA.name,
		slot_a_user_id: m.slot_a_user_id,
		// Profile slug of the snapshot occupant, resolved from the same identity
		// map the name and avatar are — so the link a renderer builds points at
		// the player it just named. Prefixed, like every other slot_a/b_* field:
		// a match row is flattened, and the tournament's slug rides alongside it
		// on the per-user payload (Decision 1, #186). Null for pending matches,
		// for unclaimed occupants, and for anyone without a slug — each of
		// which the id-URL fallback covers.
		slot_a_slug: slotA.slug,
		slot_a_avatar_url: slotA.avatar_url,
		slot_a_nation: slotASummary?.nation ?? null,
		slot_a_archetype: slotASummary?.archetype ?? null,
		slot_b_display_name: slotB.name,
		slot_b_user_id: m.slot_b_user_id,
		slot_b_slug: slotB.slug,
		slot_b_avatar_url: slotB.avatar_url,
		slot_b_nation: slotBSummary?.nation ?? null,
		slot_b_archetype: slotBSummary?.archetype ?? null,
		// Admin-only — raw handle + numeric Discord id of each side's live slot
		// occupant (null for non-admin viewers of the per-tournament endpoints,
		// for pending/bye sides, and for unclaimed slots with no linked account).
		// The handle seeds the substitute editor; the id backs `<@id>` mentions in
		// the sesh export.
		//
		// The four keys are present (as nulls) whenever a caller supplies a map at
		// all — the per-tournament reads pass an empty one for non-admins, which is
		// their established public shape. A caller that passes NO map gets the keys
		// OMITTED instead: the public per-user endpoint takes that path so these
		// admin-only fields are absent by construction rather than null-valued,
		// which would leave them in its contract for a later change to quietly
		// populate (the #110 leak shape).
		...(handleBySlotId
			? {
					slot_a_discord_username:
						handleBySlotId.get(m.slot_a_id)?.discord_username ?? null,
					slot_a_discord_id:
						handleBySlotId.get(m.slot_a_id)?.discord_id ?? null,
					slot_b_discord_username: m.slot_b_id
						? (handleBySlotId.get(m.slot_b_id)?.discord_username ?? null)
						: null,
					slot_b_discord_id: m.slot_b_id
						? (handleBySlotId.get(m.slot_b_id)?.discord_id ?? null)
						: null,
				}
			: {}),
		// Scheduled parts (migration 0029). Each carries its own time, caster
		// (rendered by display name when linked, else caster_name), and stream
		// links. An empty array means the match has no scheduled sittings yet.
		parts,
		parts_rev: m.parts_rev,
		// Stable global "Match N" handle (null for byes).
		match_number: m.match_number,
	};
}

// Batch-load (nation, starting-ruler archetype, is_winner) for every roster
// row of every game a match set links, keyed `${game_id}:${player_index}`.
// Chunked under D1's 100-param cap. The shared loader behind both match
// serialization (slot_a/b_nation + slot_a/b_archetype) and the competition
// stats' per-player picks — a few columns per game, so the cost stays in the
// /standings class even at full-tournament scale. Matches without a linked
// game contribute no game_ids — empty list → no query.
async function loadPlayerSummaryFieldsForMatches(
	env: TournamentEnv,
	matches: MatchRow[],
): Promise<Map<string, PickSummary>> {
	const gameIds = [
		...new Set(
			matches.map((m) => m.game_id).filter((id): id is string => id !== null),
		),
	];
	const out = new Map<string, PickSummary>();
	for (const ids of chunk(gameIds, CHUNK_SIZE)) {
		const res = await env.SHARE_DB.prepare(
			`SELECT game_id, player_index, nation, starting_ruler_archetype, is_winner
			 FROM player_summaries
			 WHERE game_id IN (${ids.map(() => "?").join(",")})`,
		)
			.bind(...ids)
			.all<{
				game_id: string;
				player_index: number;
				nation: string | null;
				starting_ruler_archetype: string | null;
				is_winner: number | null;
			}>();
		for (const r of res.results ?? []) {
			out.set(`${r.game_id}:${r.player_index}`, {
				nation: r.nation,
				archetype: r.starting_ruler_archetype,
				is_winner: r.is_winner,
			});
		}
	}
	return out;
}

export interface UserIdentity {
	avatar_url: string | null;
	display_name: string | null;
	// The user's profile URL slug, null when they have none. Sits here with
	// the other two because it follows the same rule they do: the snapshot pins
	// WHO played, and everything presentational about them — including the shape
	// of the link to their profile — follows that user's profile as it is now.
	slug: string | null;
}

// Whoever holds a SEAT right now, as loadLiveSlotIdentities returns it —
// `UserIdentity` plus the account behind it. This is the live half of the
// snapshot-vs-live rule: a pending match has no occupant snapshot to render,
// so matchOccupant answers from here instead.
export interface LiveSlotIdentity extends UserIdentity {
	user_id: string | null;
}

// Resolve avatar URL + display name for every distinct snapshot user_id
// referenced by the supplied matches. Chunked at CHUNK_SIZE like every other
// IN (…) read here — the distinct-user count is bounded by one tournament's
// roster for the per-tournament callers, but the per-user read
// (handleUserTournaments) spans every tournament a player has ever been in, so
// it can exceed D1's ~100 bind-parameter cap. Returns a Map keyed by user_id;
// missing rows map to nothing (callers fall back), a NULL discord_id maps to a
// null avatar (placeholder on the client). The snapshot pins WHO played
// (user_id, substitution-proof); presentation — avatar and display name —
// follows that user's current profile, matching how the rest of the site
// renders people. For pending matches (snapshot user_ids are NULL) callers can
// pass an empty match list — no users → no query.
// One side's pick summary (nation, archetype) from the linked game, keyed the
// way loadPlayerSummaryFieldsForMatches keys it. serializeMatch and the video
// archive both read crests through here, so they cannot disagree about one.
function sideSummary(
	m: MatchRow,
	side: "a" | "b",
	summaryByGamePlayer: Map<string, PickSummary> | undefined,
): PickSummary | undefined {
	const idx = side === "a" ? m.slot_a_player_index : m.slot_b_player_index;
	if (!m.game_id || idx === null) return undefined;
	return summaryByGamePlayer?.get(`${m.game_id}:${idx}`);
}

// How to render ONE occupant snapshot: a user id captured at some point, plus
// the handle frozen alongside it.
//
// The rule — current display name where the occupant claimed an account, frozen
// handle otherwise, and everything presentational from the live profile — is
// restated wherever a snapshot occupant is rendered: both sides of a match,
// every caster on a part, and the per-player pick rows in stats.ts. So it lives
// here. Easy to get backwards: preferring the frozen handle looks equally
// reasonable and is wrong, because a rename must show through.
//
// `name` falls back to the frozen handle; `slug` and `avatar_url` do not,
// because an occupant with no account has neither.
export function resolvedOccupant(
	userId: string | null,
	frozenName: string | null,
	identityByUserId: Map<string, UserIdentity> | undefined,
): { name: string | null } & Pick<UserIdentity, "slug" | "avatar_url"> {
	const resolved = userId ? identityByUserId?.get(userId) : undefined;
	return {
		name: resolved?.display_name ?? frozenName,
		slug: resolved?.slug ?? null,
		avatar_url: resolved?.avatar_url ?? null,
	};
}

// Who to show for one side of a match, and which account that is.
//
// Identity is pinned, presentation follows the profile: a decided match keeps
// the occupant captured at report time (`slot_a_user_id`) and renders them
// through resolvedOccupant, so a rename shows through while a substitution
// never reassigns a played match. A PENDING match has no snapshot, so it falls
// through to whoever holds the seat now.
//
// The snapshot-vs-live branch turns on `status`, matching the frontend family
// this mirrors (matchSlotDisplayName / matchSlotUserId in
// src/lib/tournament/match-occupant.ts). Testing the snapshot columns for null
// instead would give the same answer only for as long as every writer clears
// them on a revert-to-pending — true today (tournament/admin.ts), but that is
// an invariant held somewhere else, and the frontend already gates on status.
//
// `liveBySlotId` is loadLiveSlotIdentities' map. Callers that cannot resolve a
// live occupant (serializeMatch, the CSV export) omit it and get null for a
// pending side, which is the contract those payloads already document.
export function matchOccupant(
	m: MatchRow,
	side: "a" | "b",
	identityByUserId: Map<string, UserIdentity> | undefined,
	liveBySlotId?: Map<string, LiveSlotIdentity>,
): { name: string | null; userId: string | null } & Pick<
	UserIdentity,
	"slug" | "avatar_url"
> {
	const slotId = side === "a" ? m.slot_a_id : m.slot_b_id;
	if (m.status !== "pending") {
		const snapUserId = side === "a" ? m.slot_a_user_id : m.slot_b_user_id;
		const snapName = side === "a" ? m.slot_a_username : m.slot_b_username;
		return {
			...resolvedOccupant(snapUserId, snapName, identityByUserId),
			userId: snapUserId,
		};
	}
	const live = slotId === null ? undefined : liveBySlotId?.get(slotId);
	return {
		name: live?.display_name ?? null,
		userId: live?.user_id ?? null,
		slug: live?.slug ?? null,
		avatar_url: live?.avatar_url ?? null,
	};
}

export async function loadUserIdentitiesForMatches(
	env: TournamentEnv,
	matches: MatchRow[],
	// Parts parsed once by the caller (shared with serializeMatch). Omitted →
	// parsed here (the export path, which doesn't also re-serialize).
	partsByMatchId?: Map<string, MatchPart[]>,
): Promise<Map<string, UserIdentity>> {
	const userIds = new Set<string>();
	for (const m of matches) {
		if (m.slot_a_user_id) userIds.add(m.slot_a_user_id);
		if (m.slot_b_user_id) userIds.add(m.slot_b_user_id);
		// Every part's casters (migration 0029) resolve from the same batch.
		for (const p of partsByMatchId?.get(m.match_id) ?? parseParts(m)) {
			for (const c of p.casters) {
				if (c.user_id) userIds.add(c.user_id);
			}
		}
	}
	return loadUserIdentities(env, userIds);
}

// user_id → UserIdentity for any set of users: the match readers above and
// the predictions leaderboard (predictions.ts).
export async function loadUserIdentities(
	env: TournamentEnv,
	userIds: Iterable<string>,
): Promise<Map<string, UserIdentity>> {
	const map = new Map<string, UserIdentity>();
	for (const ids of chunk([...userIds], CHUNK_SIZE)) {
		const res = await env.SHARE_DB.prepare(
			`SELECT user_id, discord_id, ${displayNameSql("users")} AS display_name, slug, avatar_hash
			 FROM users WHERE user_id IN (${ids.map(() => "?").join(",")})`,
		)
			.bind(...ids)
			.all<{
				user_id: string;
				discord_id: string | null;
				display_name: string | null;
				slug: string | null;
				avatar_hash: string | null;
			}>();
		for (const row of res.results ?? []) {
			map.set(row.user_id, {
				avatar_url: row.discord_id
					? buildAvatarUrl(row.discord_id, row.avatar_hash)
					: null,
				display_name: row.display_name,
				slug: row.slug,
			});
		}
	}
	return map;
}

interface MatchWithRound {
	match: MatchRow;
	round: RoundRow;
}

// Admin-only live-slot identity: the raw discord_username seeds the
// substitute editor; the numeric discord_id backs real `<@id>` mentions in
// the sesh export. Neither is exposed to non-admin viewers.
interface AdminSlotIdentity {
	discord_username: string | null;
	discord_id: string | null;
}

// slot_id → AdminSlotIdentity over the live slots, for serializeMatch: the
// handles for an admin viewer, an empty map for everyone else. The admin check
// is here rather than at each call site because the handles are admin-only.
export function adminSlotIdentities(
	viewerIsAdmin: boolean,
	slots: SlotRow[],
): Map<string, AdminSlotIdentity> {
	if (!viewerIsAdmin) return new Map();
	return new Map(
		slots.map((s): [string, AdminSlotIdentity] => [
			s.slot_id,
			{ discord_username: s.discord_username, discord_id: s.discord_id },
		]),
	);
}

// adminSlotIdentities for a read that has no slot rows of its own. It loads
// the slots for an admin only, the one viewer they serve.
async function loadAdminSlotIdentities(
	env: TournamentEnv,
	viewerIsAdmin: boolean,
	tournamentId: string,
): Promise<Map<string, AdminSlotIdentity>> {
	const slots = viewerIsAdmin ? await loadSlots(env, tournamentId) : [];
	return adminSlotIdentities(viewerIsAdmin, slots);
}

// The match + round column list every match-with-round read selects, and the
// row → { match, round } split that goes with it. One definition, because the
// per-tournament read below and the per-user read (handleUserTournaments) differ
// only in their WHERE/ORDER BY — a second copy of 30 column names is how the two
// drift when a column is added to MatchRow.
const MATCH_WITH_ROUND_COLUMNS = `${MATCH_COLUMNS_M},
		   r.tournament_id, r.phase, r.division, r.round_number,
		   r.status AS round_status,
		   r.generated_at, r.started_at, r.completed_at`;

type MatchWithRoundRow = MatchRow &
	RoundRow & { round_status: RoundRow["status"] };

function splitMatchWithRound(row: MatchWithRoundRow): MatchWithRound {
	return {
		match: {
			match_id: row.match_id,
			round_id: row.round_id,
			slot_a_id: row.slot_a_id,
			slot_b_id: row.slot_b_id,
			map_pool_id: row.map_pool_id,
			map_script: row.map_script,
			pick_order_winner_slot_id: row.pick_order_winner_slot_id,
			status: row.status,
			winner_slot_id: row.winner_slot_id,
			game_id: row.game_id,
			reported_by_user_id: row.reported_by_user_id,
			reported_at: row.reported_at,
			notes: row.notes,
			slot_a_player_index: row.slot_a_player_index,
			slot_b_player_index: row.slot_b_player_index,
			match_index: row.match_index,
			slot_a_username: row.slot_a_username,
			slot_a_user_id: row.slot_a_user_id,
			slot_b_username: row.slot_b_username,
			slot_b_user_id: row.slot_b_user_id,
			parts: row.parts,
			parts_rev: row.parts_rev,
			match_number: row.match_number,
			prediction_lock_at: row.prediction_lock_at,
			created_at: row.created_at,
		},
		round: {
			round_id: row.round_id,
			tournament_id: row.tournament_id,
			phase: row.phase,
			division: row.division,
			round_number: row.round_number,
			status: row.round_status,
			generated_at: row.generated_at,
			started_at: row.started_at,
			completed_at: row.completed_at,
		},
	};
}

// game_id -> end turn, for every match that reported a save. Shared by every
// surface that shows a match's length, so no two of them can disagree about it.
// Chunked under D1's 100-param cap like the sibling reads — the list grows with
// reported matches, so binding it whole fails the read once a tournament passes
// 100 distinct linked games, and that takes down the whole tournament page: the
// page read (handleTournamentPage) builds the bracket.
async function loadTurnsForMatches(
	env: TournamentPublicEnv,
	matches: MatchRow[],
): Promise<Map<string, number>> {
	const gameIds = [
		...new Set(
			matches.map((m) => m.game_id).filter((id): id is string => id !== null),
		),
	];
	const out = new Map<string, number>();
	for (const ids of chunk(gameIds, CHUNK_SIZE)) {
		const res = await env.SHARE_DB.prepare(
			`SELECT game_id, total_turns FROM games
			 WHERE game_id IN (${ids.map(() => "?").join(",")})`,
		)
			.bind(...ids)
			.all<{ game_id: string; total_turns: number }>();
		for (const row of res.results ?? []) out.set(row.game_id, row.total_turns);
	}
	return out;
}

async function loadMatchesWithRound(
	env: TournamentEnv,
	tournamentId: string,
): Promise<MatchWithRound[]> {
	const res = await env.SHARE_DB.prepare(
		`SELECT ${MATCH_WITH_ROUND_COLUMNS}
		 FROM tournament_matches m
		 JOIN tournament_rounds r ON r.round_id = m.round_id
		 WHERE r.tournament_id = ?
		 ORDER BY r.phase, r.division, r.round_number, m.match_index, m.created_at`,
	)
		.bind(tournamentId)
		.all<MatchWithRoundRow>();
	return (res.results ?? []).map(splitMatchWithRound);
}

function clampInt(
	raw: string | null,
	fallback: number,
	min: number,
	max: number,
): number {
	if (raw === null) return fallback;
	const n = parseInt(raw, 10);
	if (Number.isNaN(n)) return fallback;
	return Math.min(max, Math.max(min, n));
}

export { loadMatchesWithRound };
