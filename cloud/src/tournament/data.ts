// D1 row types and shared queries for tournament endpoints.
//
// Handlers import these helpers rather than scattering SELECT/INSERT/UPDATE
// across the codebase. Anything that mutates a tournament also bumps
// tournaments.updated_at via bumpTournamentUpdatedAt — the tournament-stats
// games-bundle cache keys on it, so a mutation drifts the key and the next read
// recomputes. (/standings and /bracket don't cache; they recompute per read.)

import { buildAvatarUrl } from "../auth";
import { displayNameSql } from "../identity";
import type {
	Division,
	MapPoolEntry,
	MatchRef,
	MatchStatus,
	Phase,
	SlotRef,
	TournamentConfig,
} from "./types";
import type { QueryableD1 } from "../d1";

export interface TournamentRow {
	tournament_id: string;
	slug: string;
	name: string;
	description: string | null;
	status: "setup" | "swiss" | "championship" | "complete";
	division_a_name: string;
	division_b_name: string;
	swiss_wins_to_advance: number;
	swiss_losses_to_eliminate: number;
	swiss_max_rounds: number;
	// JSON array of map_pool instances: [{ id, script, options }]. The same
	// script may appear multiple times with different options. Parsed by
	// parseMapPool. (Replaced allowed_map_scripts + map_script_options in
	// migration 0019.)
	map_pool: string;
	// JSON array of external links: [{ label, url }]. Shown in the tournament's
	// "Links" menu alongside the Guide button. Parsed by parseLinks. Editable in
	// every phase (not frozen like map_pool). Added in migration 0026; defaults
	// to '[]'.
	links: string;
	// 0/1 (SQLite has no real bool). When 1 AND status='setup', the tournament
	// is visible to everyone and POST /signup is enabled. Auto-flipped
	// to 0 on the setup → swiss transition in handleStartTournament.
	signups_open: number;
	// Admin-announced start time (full ISO-8601 instant), shown as "Starts
	// <date>" during setup/sign-ups. NULL until set via the settings form.
	starts_at: string | null;
	// Stamped once, on the championship-final report that flips status →
	// 'complete'. Shown as "Ended <date>". NULL for any non-complete tournament.
	completed_at: string | null;
	// The creator. Stamped at create time (handleCreateTournament); backfilled
	// for pre-existing rows from the earliest tournament_admins row (migration
	// 0022). Drives delete authz and creator-protection in the admin list. NULL
	// only if backfill found no admin row (shouldn't happen — create always
	// inserts one).
	created_by_user_id: string | null;
	// Optional freeform prompt shown on the signup form. NULL when no question
	// is configured. Set via the settings form (migration 0023).
	signup_question: string | null;
	// 0/1. When 1, the signup form also asks for an IANA timezone and stores it
	// on the slot (migration 0055). Defaults to 0, so an existing tournament's
	// form is unchanged until an admin opts in.
	collect_timezone: number;
	// Admin-set YouTube playlist (full URL) whose uploads feed the tournament's
	// Videos tab. NULL when unset — the tab is hidden entirely. Editable in every
	// phase (like `links`, not frozen). Added in migration 0032.
	youtube_playlist_url: string | null;
	created_at: string;
	updated_at: string;
}

export interface SlotRow {
	slot_id: string;
	tournament_id: string;
	phase: Phase;
	division: Division | null;
	swiss_seed: number | null;
	championship_seed: number | null;
	discord_username: string | null;
	discord_id: string | null;
	user_id: string | null;
	// avatar_hash of the claiming user, LEFT JOINed from users by the slot
	// loaders below. NULL when the slot is unclaimed (no user_id) or the
	// claiming user has no custom Discord avatar. Feeds slotAvatarUrl().
	user_avatar_hash: string | null;
	// display_name of the claiming user, LEFT JOINed the same way. NULL when
	// the slot is unclaimed. Feeds slotDisplayName().
	user_display_name: string | null;
	// Profile slug of the claiming user, LEFT JOINed the same way. NULL when
	// the slot is unclaimed OR that user has no slug — a plain
	// column with no fallback rule, so it gets no slotSlug() sibling to
	// slotDisplayName()/slotAvatarUrl(); read it directly.
	user_slug: string | null;
	// IANA zone of the claiming user, LEFT JOINed the same way. NULL when the
	// slot is unclaimed OR that user has never saved one. Feeds slotTimezone(),
	// where it outranks the slot's own column.
	user_timezone: string | null;
	claim_banner_dismissed_at: string | null;
	// The player's answer to the tournament's optional signup_question, captured
	// at signup (migration 0023). NULL when unanswered or the slot predates the
	// question. Admin-only display in the roster.
	signup_answer: string | null;
	// The registrant's IANA zone, captured at signup when the tournament has
	// collect_timezone set (migration 0055). NULL when it didn't ask, when the
	// slot was created by an admin rather than a signup, or when the slot
	// predates the column. Travels with the occupant on a slot swap.
	timezone: string | null;
	// Set (ISO-8601) when an admin withdraws the slot mid-tournament; NULL
	// otherwise (migration 0027). Drives the `withdrawn` flag on SlotRef, which
	// excludes the slot from future pairing and from championship qualifiers.
	withdrawn_at: string | null;
	// Championship slots only: the Swiss slot this one was seeded from
	// (migration 0065). Feeds withSwissMapHistory so bracket map draws avoid
	// Swiss repeats, and the bracket read's scheduling zone and signup answer.
	// NULL for Swiss slots and pre-0065 championship slots.
	source_slot_id: string | null;
	created_at: string;
}

export interface RoundRow {
	round_id: string;
	tournament_id: string;
	phase: Phase;
	division: Division | null;
	round_number: number;
	status: "pending" | "in_progress" | "complete";
	generated_at: string | null;
	started_at: string | null;
	completed_at: string | null;
}

export interface MatchRow {
	match_id: string;
	round_id: string;
	slot_a_id: string;
	slot_b_id: string | null;
	// Assigned map_pool instance id (migration 0019). map_script is the
	// denormalized played MAPCLASS, kept for display. Null for byes.
	map_pool_id: string | null;
	map_script: string | null;
	pick_order_winner_slot_id: string | null;
	status: MatchStatus;
	winner_slot_id: string | null;
	game_id: string | null;
	reported_by_user_id: string | null;
	reported_at: string | null;
	notes: string | null;
	// Player indexes from the uploaded save (migration 0007). Populated by
	// the upload flow in games.ts when a tournament-linked game is reported;
	// NULL for matches without a linked game (bye, forfeit, pending).
	slot_a_player_index: number | null;
	slot_b_player_index: number | null;
	// 1-based position of this match within its round (migration 0008).
	// Set at INSERT time by every code path that creates matches. Drives
	// deterministic ORDER BY in loadMatches; consumed by
	// generateChampionshipFollowup to pair winners by structural position.
	match_index: number | null;
	// Slot occupant snapshot at report time (migration 0024). Captured when
	// status flips out of 'pending' or at INSERT for byes; cleared back to
	// NULL when an admin retro-edits a match back to 'pending'. Render layer
	// prefers these for non-pending matches so a later substitution doesn't
	// rewrite historical names/avatars.
	slot_a_username: string | null;
	slot_a_user_id: string | null;
	slot_b_username: string | null;
	slot_b_user_id: string | null;
	// Scheduled parts (migration 0029), a raw JSON array parsed by parseParts.
	// A match is one game played across one or more sittings ("parts"); each
	// part carries its own schedule, casters, and stream links. Editable by an admin
	// or either participant on any non-bye match (scheduling ahead while pending,
	// attaching streams after it's played). Supersedes the per-match 0025 schedule
	// columns (scheduled_at/stream_url/caster_*), which still exist on the row but
	// are backfilled into parts and no longer read (omitted here so nothing
	// reaches for them by mistake).
	parts: string;
	// Optimistic-concurrency version for `parts`: bumped on every write, and
	// writers condition their UPDATE on the value they read (see 0029).
	parts_rev: number;
	// Persisted global "Match N" (migration 0030): assigned per tournament
	// when the match is created (nextMatchNumberSql) and kept for as long as
	// the row exists; NULL for byes (never numbered).
	match_number: number | null;
	// When predictions on this match close (migration 0066). Written by the
	// schedule writer and a revert to pending; read through isPredictionLocked
	// (predictions.ts), never compared directly.
	prediction_lock_at: string | null;
	created_at: string;
}

// One stream recording for a part: a URL plus an optional human tag distinguishing
// it from the others on the same part ("alcaras POV", "Cast"). label is null
// when untagged.
export interface MatchPartStream {
	url: string;
	label: string | null;
}

// One caster on a part. Mirrors the 0025 occupant model: user_id links a
// Per-Ankh user (else null); name is the canonical username when linked or free
// text otherwise. A part's casters are ordered — index 0 is the streamer, the
// rest co-casters.
export interface MatchPartCaster {
	user_id: string | null;
	name: string | null;
}

// One sitting of a match (migration 0029). id is stable within the match so
// edits/deletes can target a part. scheduled_at is a full ISO-8601 UTC instant
// or null (not yet scheduled).
export interface MatchPart {
	id: string;
	scheduled_at: string | null;
	casters: MatchPartCaster[];
	streams: MatchPartStream[];
}

export interface TournamentEnv {
	SHARE_DB: QueryableD1;
}

export async function loadTournamentBySlug(
	env: TournamentEnv,
	slug: string,
): Promise<TournamentRow | null> {
	return env.SHARE_DB.prepare("SELECT * FROM tournaments WHERE slug = ?")
		.bind(slug)
		.first<TournamentRow>();
}

export async function loadTournamentById(
	env: TournamentEnv,
	id: string,
): Promise<TournamentRow | null> {
	return env.SHARE_DB.prepare(
		"SELECT * FROM tournaments WHERE tournament_id = ?",
	)
		.bind(id)
		.first<TournamentRow>();
}

// Resolve a path identifier that may be either form: the 21-char nanoid id or
// the URL slug. What makes this free is that every public sub-resource read
// loads the whole tournament row anyway (loadTournamentForViewer, public.ts) —
// so accepting a slug is a different WHERE, not an extra query. That is what
// lets the frontend ask for a tournament's detail and its sub-resources in one
// wave instead of resolving the slug to an id first (issue #292, Class B).
//
// `ORDER BY` because the OR has two arms that could both match: an id is drawn
// from an alphabet that includes the slug's, so a nanoid could in principle
// *be* another tournament's slug. Vanishingly unlikely, but without this the
// row a collision returns is whichever one the query plan reached first. The id
// is the primary key, so it wins.
export async function loadTournamentByIdOrSlug(
	env: TournamentEnv,
	idOrSlug: string,
): Promise<TournamentRow | null> {
	return env.SHARE_DB.prepare(
		`SELECT * FROM tournaments
		 WHERE tournament_id = ? OR slug = ?
		 ORDER BY (tournament_id = ?) DESC
		 LIMIT 1`,
	)
		.bind(idOrSlug, idOrSlug, idOrSlug)
		.first<TournamentRow>();
}

export async function loadSlots(
	env: TournamentEnv,
	tournamentId: string,
): Promise<SlotRow[]> {
	const res = await env.SHARE_DB.prepare(
		`SELECT s.*, u.avatar_hash AS user_avatar_hash,
		        ${displayNameSql("u")} AS user_display_name,
		        u.slug AS user_slug, u.timezone AS user_timezone
		 FROM tournament_slots s
		 LEFT JOIN users u ON u.user_id = s.user_id
		 WHERE s.tournament_id = ?
		 ORDER BY s.phase, s.division, s.swiss_seed, s.championship_seed`,
	)
		.bind(tournamentId)
		.all<SlotRow>();
	return res.results ?? [];
}

export interface AdminRosterRow {
	user_id: string;
	display_name: string;
	slug: string | null;
	discord_id: string;
	avatar_hash: string | null;
}

// A tournament's admins, for the detail header's meta strip and the admin
// management list. The creator is inserted into tournament_admins at create
// time, so the earliest granted_at row is the owner; any later rows are
// co-admins added afterward. (user_id ASC is a deterministic tiebreaker for the
// degenerate same-second case.) Joined to users for display_name + avatar —
// both always present (display_name is NOT NULL; discord_id always yields a
// buildAvatarUrl result). user_id and slug are for the admin list only: the
// public detail maps each row to its name and avatar.
export async function loadAdminRoster(
	env: TournamentEnv,
	tournamentId: string,
): Promise<AdminRosterRow[]> {
	const res = await env.SHARE_DB.prepare(
		`SELECT ta.user_id, ${displayNameSql("u")} AS display_name, u.slug,
		        u.discord_id, u.avatar_hash
		 FROM tournament_admins ta
		 JOIN users u ON u.user_id = ta.user_id
		 WHERE ta.tournament_id = ?
		 ORDER BY ta.granted_at ASC, ta.user_id ASC`,
	)
		.bind(tournamentId)
		.all<AdminRosterRow>();
	return res.results ?? [];
}

// Whether anyone has made a championship prediction in this tournament
// (migration 0066). The detail carries it so a complete tournament shows its
// Predictions tab only when there is a leaderboard behind it.
export async function loadHasPredictions(
	env: TournamentEnv,
	tournamentId: string,
): Promise<boolean> {
	const row = await env.SHARE_DB.prepare(
		`SELECT EXISTS (SELECT 1 FROM tournament_predictions WHERE tournament_id = ?1)
		     OR EXISTS (SELECT 1 FROM tournament_champion_predictions WHERE tournament_id = ?1)
		     AS has_predictions`,
	)
		.bind(tournamentId)
		.first<{ has_predictions: number }>();
	return row?.has_predictions === 1;
}

// A tournament's row in tournament_discord_config (migration 0070): where the
// Discord bot posts and which roles it pings.
export interface DiscordConfigRow {
	tournament_id: string;
	tournament_channel_id: string;
	stream_role_id: string;
	casters_channel_id: string;
	casters_role_id: string;
	last_daily_on: string | null;
}

// Null when the bot does not post for the tournament.
export async function loadDiscordConfig(
	env: TournamentEnv,
	tournamentId: string,
): Promise<DiscordConfigRow | null> {
	return env.SHARE_DB.prepare(
		"SELECT * FROM tournament_discord_config WHERE tournament_id = ?",
	)
		.bind(tournamentId)
		.first<DiscordConfigRow>();
}

export async function loadRounds(
	env: TournamentEnv,
	tournamentId: string,
): Promise<RoundRow[]> {
	const res = await env.SHARE_DB.prepare(
		"SELECT * FROM tournament_rounds WHERE tournament_id = ? ORDER BY phase, division, round_number",
	)
		.bind(tournamentId)
		.all<RoundRow>();
	return res.results ?? [];
}

// Explicit column list matching MatchRow. Not `SELECT *`: the row still
// physically carries the dead 0025 schedule columns (superseded by `parts`,
// see migration 0029), and a `*` would spread their frozen backfill-era
// values into handler responses alongside the live `parts`.
const MATCH_COLUMN_NAMES = [
	"match_id",
	"round_id",
	"slot_a_id",
	"slot_b_id",
	"map_pool_id",
	"map_script",
	"pick_order_winner_slot_id",
	"status",
	"winner_slot_id",
	"game_id",
	"reported_by_user_id",
	"reported_at",
	"notes",
	"slot_a_player_index",
	"slot_b_player_index",
	"match_index",
	"slot_a_username",
	"slot_a_user_id",
	"slot_b_username",
	"slot_b_user_id",
	"parts",
	"parts_rev",
	"match_number",
	"prediction_lock_at",
	"created_at",
] as const;
const MATCH_COLUMNS = MATCH_COLUMN_NAMES.join(", ");
// Qualified for JOIN queries where round columns would shadow (round_id,
// status exist on both tables). Exported for the match+round projections in
// public.ts, which join rounds (and, per user, slots) on top of these.
export const MATCH_COLUMNS_M = MATCH_COLUMN_NAMES.map((c) => `m.${c}`).join(
	", ",
);

// Every match attributable to one player, as a match_id sub-select taking FOUR
// binds of the same user_id. Every reader must agree on this rule or the
// profile contradicts itself: the `tournament_participant` flag, for example,
// decides whether the Tournaments tab renders at all (handleUserProfile) —
// hence one fragment rather than a predicate per reader.
//
// The rule mirrors what the render layer applies in
// src/lib/tournament/match-occupant.ts: prefer the report-time occupant
// snapshot (migration 0024) for a decided match, and fall through to the LIVE
// slot exactly where the render layer does. Both halves are load-bearing — the
// snapshot is what keeps a substitution from retroactively reassigning played
// matches to the substitute, and it doesn't exist for pending matches, which
// are exactly the tab's upcoming rows.
//
// The fallthrough is PER SIDE and has two triggers, mirroring
// matchSlotDisplayName's `status !== "pending" && snap != null` branch:
//   • the match is still pending — no snapshot has been taken yet; or
//   • it decided with a NULL snapshot on that side, which happens whenever the
//     occupant hadn't claimed their slot at report time (the snapshot writers
//     store `slot?.user_id ?? null`, and the login auto-claim in auth.ts never
//     backfills it). Without this the match would be unattributable to anyone:
//     the render layer already shows that side's live occupant, so keying
//     selection off the live slot agrees with it.
// A decided match with a non-null snapshot never takes the fallthrough, so the
// substitute still can't inherit a game they didn't play.
//
// Written as a UNION of four single-table legs rather than one OR'd predicate,
// because an OR that spans tables can't be indexed: SQLite's MULTI-INDEX OR
// optimization only fires when every branch searches the SAME table, and the
// live halves sit on the joined tournament_slots row. The combined form plans
// as a full `SCAN m` even with the snapshot columns indexed (see migration
// 0035); as a UNION each leg takes an index and the caller resolves the id list
// through the matches PK.
//
// Each leg is one side of one rule, in the order stated above. UNION (not UNION
// ALL) de-duplicates, which covers a player owning both sides of one match —
// the case the old live-only OR-join needed a DISTINCT for.
//
// Byes are NOT filtered here: each caller excludes them on the outer query (see
// USER_MATCHES_WHERE) so the filter isn't repeated in all four legs.
export const USER_MATCH_IDS_SQL = `
	SELECT match_id FROM tournament_matches
	 WHERE slot_a_user_id = ? AND status != 'pending'
	UNION
	SELECT match_id FROM tournament_matches
	 WHERE slot_b_user_id = ? AND status != 'pending'
	UNION
	SELECT lm.match_id FROM tournament_slots s
	  JOIN tournament_matches lm ON lm.slot_a_id = s.slot_id
	 WHERE s.user_id = ?
	   AND (lm.status = 'pending' OR lm.slot_a_user_id IS NULL)
	UNION
	SELECT lm.match_id FROM tournament_slots s
	  JOIN tournament_matches lm ON lm.slot_b_id = s.slot_id
	 WHERE s.user_id = ?
	   AND (lm.status = 'pending' OR lm.slot_b_user_id IS NULL)`;

// The whole predicate, for a query that has aliased tournament_matches as `m`:
// attributable to the player AND not a bye. Byes auto-resolve, were never
// played or scheduled, and the shared match table filters them out anyway
// (matchStatusGroup → null) — so a player whose only match in a tournament was
// a bye has nothing to render, and every reader must agree on that too.
export const USER_MATCHES_WHERE = `m.status != 'bye'
	   AND m.match_id IN (${USER_MATCH_IDS_SQL})`;

export async function loadMatches(
	env: TournamentEnv,
	tournamentId: string,
): Promise<MatchRow[]> {
	const res = await env.SHARE_DB.prepare(
		`SELECT ${MATCH_COLUMNS_M} FROM tournament_matches m
		 JOIN tournament_rounds r ON r.round_id = m.round_id
		 WHERE r.tournament_id = ?
		 ORDER BY r.phase, r.division, r.round_number, m.match_index, m.created_at`,
	)
		.bind(tournamentId)
		.all<MatchRow>();
	return res.results ?? [];
}

export async function loadMatch(
	env: TournamentEnv,
	matchId: string,
): Promise<MatchRow | null> {
	return env.SHARE_DB.prepare(
		`SELECT ${MATCH_COLUMNS} FROM tournament_matches WHERE match_id = ?`,
	)
		.bind(matchId)
		.first<MatchRow>();
}

export async function loadRound(
	env: TournamentEnv,
	roundId: string,
): Promise<RoundRow | null> {
	return env.SHARE_DB.prepare(
		"SELECT * FROM tournament_rounds WHERE round_id = ?",
	)
		.bind(roundId)
		.first<RoundRow>();
}

// Tournament-scoped match load, with the match's round. Returns null if the
// match doesn't exist OR its round belongs to a different tournament. A
// handler that takes a match_id from the URL calls this before any check that
// reads the match, so a later refusal (MATCH_NOT_PENDING, say) can't reveal
// that a match exists in another tournament.
export async function loadMatchInTournament(
	env: TournamentEnv,
	matchId: string,
	tournamentId: string,
): Promise<{ match: MatchRow; round: RoundRow } | null> {
	const match = await loadMatch(env, matchId);
	if (!match) return null;
	const round = await loadRound(env, match.round_id);
	if (!round || round.tournament_id !== tournamentId) return null;
	return { match, round };
}

export async function loadSlot(
	env: TournamentEnv,
	slotId: string,
): Promise<SlotRow | null> {
	return env.SHARE_DB.prepare(
		`SELECT s.*, u.avatar_hash AS user_avatar_hash,
		        ${displayNameSql("u")} AS user_display_name,
		        u.slug AS user_slug, u.timezone AS user_timezone
		 FROM tournament_slots s
		 LEFT JOIN users u ON u.user_id = s.user_id
		 WHERE s.slot_id = ?`,
	)
		.bind(slotId)
		.first<SlotRow>();
}

// Whether a user occupies either side of a match — the participation test
// shared by every rule that turns on it, such as the caster endpoints' refusal
// to let a player touch the caster list on their own match (403
// PARTICIPANT_CANNOT_CAST). One definition, so the rules can't drift into
// disagreeing about who is playing.
//
// Reads the LIVE slots rather than the match's report-time snapshot: the live
// occupant is whoever can act on the match now, which is what lets a substitute
// schedule the game they inherited. On a pending match the two readings agree
// anyway. They can differ only for a caller that also allows a decided match,
// such as uncast.
export async function isMatchParticipant(
	env: TournamentEnv,
	match: Pick<MatchRow, "slot_a_id" | "slot_b_id">,
	userId: string,
): Promise<boolean> {
	const slotA = await loadSlot(env, match.slot_a_id);
	if (slotA?.user_id === userId) return true;
	if (!match.slot_b_id) return false;
	const slotB = await loadSlot(env, match.slot_b_id);
	return slotB?.user_id === userId;
}

// Tournament-scoped slot load. Returns null if the slot doesn't exist OR
// belongs to a different tournament. Use this whenever a handler accepts a
// slot_id from request input — the URL pins one tournament, the body must
// not be allowed to splice in a slot from another.
export async function loadSlotInTournament(
	env: TournamentEnv,
	slotId: string,
	tournamentId: string,
): Promise<SlotRow | null> {
	return env.SHARE_DB.prepare(
		`SELECT s.*, u.avatar_hash AS user_avatar_hash,
		        ${displayNameSql("u")} AS user_display_name,
		        u.slug AS user_slug, u.timezone AS user_timezone
		 FROM tournament_slots s
		 LEFT JOIN users u ON u.user_id = s.user_id
		 WHERE s.slot_id = ? AND s.tournament_id = ?`,
	)
		.bind(slotId, tournamentId)
		.first<SlotRow>();
}

// Bump updated_at on any mutation. The tournament-stats games-bundle cache
// (cloud/src/stats/cache.ts) embeds this in its key, so a mutation drifts the
// key, the next read recomputes, and the orphaned entry dies by TTL. /standings
// and /bracket don't consume it — they recompute on every read.
export async function bumpTournamentUpdatedAt(
	env: TournamentEnv,
	tournamentId: string,
): Promise<void> {
	await env.SHARE_DB.prepare(
		"UPDATE tournaments SET updated_at = datetime('now') WHERE tournament_id = ?",
	)
		.bind(tournamentId)
		.run();
}

// Public avatar URL for a slot's occupant, or null when the slot is
// unclaimed (no discord_id pinned yet). buildAvatarUrl always yields a URL
// once discord_id is present — falling back to Discord's default avatar when
// the user has no custom one — so null here means "show the unclaimed
// fallback" (the EFFECTUNIT_ENLIST_ICON sprite) on the client.
//
// Takes only the columns it reads so callers that project a narrow slot row
// (the per-user tournaments read) can reuse it instead of re-inlining the rule.
export function slotAvatarUrl(
	row: Pick<SlotRow, "discord_id" | "user_avatar_hash">,
): string | null {
	return row.discord_id
		? buildAvatarUrl(row.discord_id, row.user_avatar_hash)
		: null;
}

// Public display label for a slot's occupant: the claiming user's Discord
// display name, falling back to the stored discord_username for unclaimed
// slots (for free-text admin adds that's whatever name the admin typed, so
// the fallback shows it verbatim). The site labels people by display_name
// everywhere; the raw @handle stays storage-level (claim matching, pre-link
// canonicalization) and is never the rendered label. Narrow param, same reason
// as slotAvatarUrl above.
export function slotDisplayName(
	row: Pick<SlotRow, "user_display_name" | "discord_username">,
): string | null {
	return row.user_display_name ?? row.discord_username;
}

// The IANA zone to schedule a slot's occupant in: the account zone of whoever
// holds the seat now, else the zone the seat's registrant gave at signup.
//
// The order is the whole point of the column pair (migration 0055). A zone
// stored on the slot is a snapshot of whoever signed up, and substituting the
// occupant (handlePatchSlot) does not touch it — so reading the account zone
// first is what makes a substituted seat describe the player sitting in it.
// The slot's own column is what a registrant with no account zone still gets.
// NULL when neither is known; the DM then falls back to the free-text
// signup_answer and finally to "(timezone TBD)". Narrow param, same reason as
// slotAvatarUrl above.
export function slotTimezone(
	row: Pick<SlotRow, "user_timezone" | "timezone">,
): string | null {
	return row.user_timezone ?? row.timezone;
}

// One seat occupant, as recorded at some moment: the 0024 match snapshot,
// a prediction's pick-time seats (0066), or a live slot.
export interface SeatOccupant {
	user_id: string | null;
	username: string | null;
}

// Whether two records of a seat name the same person. Identity is the linked
// account when both have one, else the stored Discord handle (a free-text sub
// has no user_id until they claim, and claiming doesn't make them someone
// else).
export function sameOccupant(a: SeatOccupant, b: SeatOccupant): boolean {
	return a.user_id != null && b.user_id != null
		? a.user_id === b.user_id
		: a.username === b.username;
}

// Decided matches a seat's current occupant did not play, keyed slot_id →
// match_ids. A substitution keeps the seat (and its record) but changes who
// sits in it; the report-time snapshot (migration 0024) still names who
// played each game. Seeding reads this twice: a substitute is seeded on their
// own games rather than on results they inherited, and the rematch swap
// doesn't count an inherited game as one they played.
//
// Identity is sameOccupant's rule. A match with no snapshot is the
// occupant's own.
export function inheritedMatchIdsBySlot(
	slots: SlotRow[],
	matches: MatchRow[],
): Map<string, Set<string>> {
	const slotById = new Map(slots.map((s) => [s.slot_id, s]));
	const out = new Map<string, Set<string>>();
	const check = (
		slotId: string | null,
		snapUserId: string | null,
		snapUsername: string | null,
		matchId: string,
	) => {
		const seat = slotId == null ? undefined : slotById.get(slotId);
		if (!seat || (snapUserId == null && snapUsername == null)) return;
		if (
			sameOccupant(
				{ user_id: snapUserId, username: snapUsername },
				{ user_id: seat.user_id, username: seat.discord_username },
			)
		)
			return;
		const set = out.get(seat.slot_id) ?? new Set<string>();
		set.add(matchId);
		out.set(seat.slot_id, set);
	};
	for (const m of matches) {
		if (m.status === "pending") continue;
		check(m.slot_a_id, m.slot_a_user_id, m.slot_a_username, m.match_id);
		check(m.slot_b_id, m.slot_b_user_id, m.slot_b_username, m.match_id);
	}
	return out;
}

// Convert D1 rows → in-memory refs used by the pure-function algorithms.
export function slotRowToRef(row: SlotRow): SlotRef {
	return {
		slot_id: row.slot_id,
		phase: row.phase,
		division: row.division,
		swiss_seed: row.swiss_seed,
		championship_seed: row.championship_seed,
		withdrawn: row.withdrawn_at != null,
	};
}

export function matchRowToRef(
	row: MatchRow,
	round: { round_number: number; phase: Phase; division: Division | null },
): MatchRef {
	return {
		match_id: row.match_id,
		round_id: row.round_id,
		round_number: round.round_number,
		phase: round.phase,
		division: round.division,
		slot_a_id: row.slot_a_id,
		slot_b_id: row.slot_b_id,
		map_pool_id: row.map_pool_id,
		map_script: row.map_script,
		status: row.status,
		winner_slot_id: row.winner_slot_id,
	};
}

export function tournamentConfig(t: TournamentRow): TournamentConfig {
	return {
		swiss_wins_to_advance: t.swiss_wins_to_advance,
		swiss_losses_to_eliminate: t.swiss_losses_to_eliminate,
		swiss_max_rounds: t.swiss_max_rounds,
	};
}

export class MapConfigError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "MapConfigError";
	}
}

// Parse the JSON-encoded map_pool column into instances. Throws MapConfigError
// on hard corruption (bad JSON, not an array). Individual malformed entries
// (missing id/script, bad option values) are skipped leniently — every option
// has an XML fallback at render time, so a partially-bad blob degrades rather
// than bricking the tournament. An empty array is a legitimate state during
// status='setup' (create accepts the field as optional so the public modal can
// omit it). Match-generation call sites are gated by handleStartTournament,
// which rejects an empty pool before any transition out of 'setup'.
export function parseMapPool(t: TournamentRow): MapPoolEntry[] {
	let parsed: unknown;
	try {
		parsed = JSON.parse(t.map_pool);
	} catch {
		throw new MapConfigError(
			`map_pool JSON is corrupted for tournament ${t.tournament_id}`,
		);
	}
	if (!Array.isArray(parsed)) {
		throw new MapConfigError(
			`map_pool must be a JSON array for tournament ${t.tournament_id}`,
		);
	}
	const out: MapPoolEntry[] = [];
	for (const raw of parsed) {
		if (typeof raw !== "object" || raw === null) continue;
		const e = raw as Record<string, unknown>;
		if (typeof e.id !== "string" || typeof e.script !== "string") continue;
		const options: Record<string, string | boolean> = {};
		if (typeof e.options === "object" && e.options !== null) {
			for (const [k, v] of Object.entries(
				e.options as Record<string, unknown>,
			)) {
				if (typeof v === "string" || typeof v === "boolean") options[k] = v;
			}
		}
		out.push({ id: e.id, script: e.script, options });
	}
	return out;
}

// Parse the JSON-encoded links column into [{ label, url }]. Lenient: returns []
// on any hard corruption (bad JSON / not an array) rather than throwing — links
// aren't load-bearing for tournament integrity (unlike map_pool), so a bad blob
// should degrade to "no links", never break the page. Individual malformed
// entries are skipped.
//
// Only plain web URLs are allowed anywhere a stored link is rendered as an
// href (tournament links, part streams) — anything else (javascript:, data:,
// mailto:, …) is dropped on read as defense-in-depth against hand-edited rows.
function isSafeHttpUrl(url: string): boolean {
	try {
		return ["https:", "http:"].includes(new URL(url).protocol);
	} catch {
		return false;
	}
}

// SECURITY: also drops any entry whose url isn't http(s). The write path already
// enforces this (LinkUrlSchema), but these are rendered as hrefs, so this is
// defense-in-depth against a hand-edited or otherwise corrupted blob ever
// surfacing a javascript:/data: URL to a clicker.
export function parseLinks(t: TournamentRow): { label: string; url: string }[] {
	let parsed: unknown;
	try {
		parsed = JSON.parse(t.links);
	} catch {
		return [];
	}
	if (!Array.isArray(parsed)) return [];
	const out: { label: string; url: string }[] = [];
	for (const raw of parsed) {
		if (typeof raw !== "object" || raw === null) continue;
		const e = raw as Record<string, unknown>;
		if (typeof e.label !== "string" || typeof e.url !== "string") continue;
		if (!isSafeHttpUrl(e.url)) continue;
		out.push({ label: e.label, url: e.url });
	}
	return out;
}

// Rebuild one match's rows in tournament_match_casters (migration 0034) from
// the match's STORED `parts` blob — never from the array a writer happens to
// hold in memory. Deriving from the persisted value is what makes this
// idempotent and self-healing: re-running it can't drift from the blob, and
// player.ts's CAS retry loop can re-enter it safely.
//
// Call it from EVERY `parts` writer, immediately after that writer's
// `parts_rev` CAS lands (there are exactly two: the admin schedule PATCH and
// caster self-service). The delete + re-insert pair goes through one batch so a
// reader can't observe the match mid-rebuild.
//
// Joining `users` both filters out free-text casters (null user_id — only
// linked casters can be attributed to a profile) and guarantees the FK, so a
// corrupt blob naming an unknown user degrades to a missing row rather than
// failing the write that already committed. OR IGNORE absorbs a blob that lists
// the same user twice on one part.
export async function syncMatchCasters(
	env: TournamentEnv,
	matchId: string,
): Promise<void> {
	await env.SHARE_DB.batch([
		env.SHARE_DB.prepare(
			"DELETE FROM tournament_match_casters WHERE match_id = ?",
		).bind(matchId),
		env.SHARE_DB.prepare(
			`INSERT OR IGNORE INTO tournament_match_casters (match_id, part_id, user_id)
			 SELECT m.match_id, json_extract(p.value, '$.id'), u.user_id
			 FROM tournament_matches m,
			      json_each(m.parts) AS p,
			      json_each(p.value, '$.casters') AS c,
			      users u
			 WHERE m.match_id = ?
			   AND json_valid(m.parts)
			   AND json_extract(p.value, '$.id') IS NOT NULL
			   AND u.user_id = json_extract(c.value, '$.user_id')`,
		).bind(matchId),
	]);
}

// Parse the JSON-encoded parts column (migration 0029) into MatchPart[].
// Lenient like parseLinks: bad JSON / non-array degrades to [] rather than
// throwing (parts aren't load-bearing for tournament integrity), and malformed
// entries/streams are skipped. Order is preserved — it's the part display order.
//
// SECURITY: drops any stream whose url isn't http(s). The write path already
// enforces a youtube/twitch host allowlist (PatchMatchPartsSchema), but stream
// urls render as hrefs, so this is defense-in-depth against a hand-edited or
// corrupted blob surfacing a javascript:/data: URL to a clicker.
export function parseParts(m: MatchRow): MatchPart[] {
	let parsed: unknown;
	try {
		parsed = JSON.parse(m.parts);
	} catch {
		return [];
	}
	if (!Array.isArray(parsed)) return [];
	const out: MatchPart[] = [];
	for (const raw of parsed) {
		if (typeof raw !== "object" || raw === null) continue;
		const e = raw as Record<string, unknown>;
		if (typeof e.id !== "string") continue;
		const casters: MatchPartCaster[] = [];
		if (Array.isArray(e.casters)) {
			for (const rawCaster of e.casters) {
				if (typeof rawCaster !== "object" || rawCaster === null) continue;
				const c = rawCaster as Record<string, unknown>;
				const user_id = typeof c.user_id === "string" ? c.user_id : null;
				const name = typeof c.name === "string" ? c.name : null;
				if (user_id === null && name === null) continue; // empty caster
				casters.push({ user_id, name });
			}
		}
		const streams: MatchPartStream[] = [];
		if (Array.isArray(e.streams)) {
			for (const rawStream of e.streams) {
				if (typeof rawStream !== "object" || rawStream === null) continue;
				const v = rawStream as Record<string, unknown>;
				if (typeof v.url !== "string") continue;
				if (!isSafeHttpUrl(v.url)) continue;
				streams.push({
					url: v.url,
					label: typeof v.label === "string" ? v.label : null,
				});
			}
		}
		out.push({
			id: e.id,
			scheduled_at: typeof e.scheduled_at === "string" ? e.scheduled_at : null,
			casters,
			streams,
		});
	}
	return out;
}
