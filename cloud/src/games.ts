// /v1/games endpoints — upload, list, detail, delete.
//
// Upload shape:
//   - Auth: Discord session cookie
//   - Storage: gzipped JSON blob + raw ZIP, both in R2 under prefixes
//   - Indexing: D1 inserts into games + player_summaries + game_player_turn
//     + tech_events + law_events; OnlineID auto-link for picker pre-check
//   - Dedup: SHA-256 of raw ZIP, scoped per user
//
// The blob is FullGameData (spec §3); see cloud/src/schemas/game.ts.

import { nanoid } from "nanoid";
import * as v from "valibot";
import {
	FullGameDataSchema,
	GamePatchSchema,
	UploaderPlayerIndexSchema,
	type FullGameData,
	type PlayerRosterEntry,
} from "./schemas/game";
import {
	cloudCorsHeaders,
	decompressWithLimit,
	errorResponse,
	escapeLikeValue,
	getClientIp,
	jsonResponse,
	sha256Hex,
} from "./util";
// Reaching across the package boundary, which cloud/ does only for a module
// that drags nothing with it — gdp-basket.ts is deliberately dependency-free
// (no $lib aliases) so the Worker bundle can hold the one definition of the
// basket rather than a mirror of it that drifts.
import {
	gdpForTurn,
	type PricePoint,
	pricesByTurn,
} from "../../src/lib/game-detail/gdp-basket";
import {
	FIRST_PROMOTIONS,
	PROMOTION_EFFECT_UNITS,
} from "../../src/lib/generated/effect-units";
import { MAX_COMPRESSED } from "../../src/lib/parser/extract-zip";
import { compareSemver } from "../../src/lib/utils/semver";
import { winningSeats, type WinnerRecord } from "../../src/lib/winning-team";
import { WONDER_CULTURE_PREREQ } from "./generated/wonders";
import { sessionFromRequest } from "./session";
import {
	buildAdminGameFilterWhere,
	buildUserScopeWhere,
	gameListOrderSql,
	gameNationSql,
	loadUploaderSeat,
	nationSearchSql,
	noChallengeRunsSql,
	parseAdminGameFilter,
	parseGameListQuery,
	parseScopeParam,
	uploaderPlayerIndexSql,
} from "./games-scope";
import type { SessionData, SessionEnv } from "./session";
import { isSiteAdmin, siteAdminActor, type AdminActingVia } from "./admin";
import { buildAvatarUrl } from "./auth";
import { displayNameSql } from "./identity";
import {
	captureOnlineIds,
	onlineIdIsSeatEvidenceSql,
	UNAMBIGUOUS_ONLINE_ID_OWNERS_SQL,
} from "./online-ids";
import { momentumCurve, twoHumanSeats } from "./momentum";
import { MOMENTUM_MODEL_VERSION } from "./generated/momentum";
import {
	generateMomentumSummary,
	type MomentumSummaryEnv,
} from "./momentum-summary/generate";
import {
	loadMomentumSummaryForGame,
	momentumSummaryInsert,
	storedSummary,
	SUMMARY_COLUMNS_SQL,
	SUMMARY_JOIN_SQL,
	summaryMayBeAttempted,
	type MomentumSummaryRow,
	type SummaryColumns,
} from "./momentum-summary/store";
import { beginR2Op, logError, logWarn, setLogField } from "./log";
import { blankPlayerEmails, SaveArchiveError } from "./player-email";
import {
	gameScreenshotInsert,
	loadScreenshotsForGame,
	screenshotReportInsert,
	type GameScreenshotState,
} from "./screenshots/reimport";
import { OBJECT_STORED_WHERE } from "./screenshots/scope";
import {
	deleteGameScreenshots,
	type ScreenshotStorageEnv,
} from "./screenshots/storage";
import { removeMapPicture } from "./map-picture/storage";
import { enforceReadRateLimit, type ReadBudget } from "./read-budget";
import { isTournamentAdmin } from "./tournament/authz";
import {
	fedMatchBlockReason,
	fedMatchStatements,
	logFedMatchDeleted,
	maybeAdvanceAfterMatchReport,
} from "./tournament/admin";
import type { BracketPosition } from "./tournament/bracket";
import {
	buildSummaryGameContext,
	derivePlayerSummary,
} from "./derive-player-summary";
import { deriveLeaderReigns } from "./derive-leader-reigns";
import { blobTurnStyle } from "./derive-turn-order";
import { invalidateStatsCache } from "./stats/cache";
import { chunk, CHUNK_SIZE } from "./stats/aggregate";
import { getBlobCached, invalidateBlob, readBlob } from "./blob-cache";
import {
	challengeSubmissionInsert,
	linkChallengeSubmission,
	loadChallengeForUpload,
	loadSubmissionForGame,
	isRunOnOpenChallenge,
	submissionRow,
	type ChallengeSubmissionRow,
	type ChallengeUploadContext,
} from "./challenges/link";
import {
	asScorable,
	CHALLENGE_MIN_PARSER_VERSION,
	scoreChallenge,
} from "./challenges/scoring";
import type { Verdict } from "./challenges/types";
import type { QueryableD1, EventsEnv } from "./d1";

export interface GamesEnv
	extends
		SessionEnv,
		EventsEnv,
		ScreenshotStorageEnv,
		// GET /v1/games/:id writes the momentum summary (issue #406).
		MomentumSummaryEnv {
	SHARE_BUCKET: R2Bucket;
	SHARE_DB: QueryableD1;
	ALLOWED_ORIGINS: string;
	// Bearer token for the headless admin sweeps (`./per-ankh admin
	// reparse-all` and `reindex-all`), read by siteAdminFromCliToken. Declared
	// here as well as on AdminCliAuthEnv for the same reason ADMIN_DISCORD_ID
	// is declared on both SessionEnv and AdminAuthEnv: the gate owns the
	// contract, the env this Worker's handlers are typed against has to carry
	// the field.
	ADMIN_CLI_TOKEN?: string;
	// Upload-bucket rate limits (apply to uploads + reimports together).
	// Strings because wrangler.toml `[vars]` are always strings at runtime;
	// parsed with parseInt at the call site.
	PER_USER_UPLOADS_PER_HOUR: string;
	PER_IP_UPLOADS_PER_HOUR: string;
	GLOBAL_UPLOADS_PER_HOUR: string;
	// Challenge read ceilings (challenges/handlers.ts) — optional vars, the
	// constants there are the defaults.
	CHALLENGE_VIEW_PER_HOUR?: string;
	CHALLENGE_LINK_VIEW_PER_HOUR?: string;
	// Link-preview card read ceiling (og-card/handler.ts) — same shape.
	OG_CARD_VIEW_PER_HOUR?: string;
	// Momentum summary status read ceiling (momentum-summary/handler.ts),
	// same shape.
	MOMENTUM_SUMMARY_VIEW_PER_HOUR?: string;
	// Map picture read ceiling (map-picture/handler.ts), same shape.
	MAP_PICTURE_VIEW_PER_HOUR?: string;
}

// Size limits (spec §4). The challenge-map upload shares them — the map is
// a save and its blob is a parse, same as any other upload. The ZIP limit is
// the browser parser's own, MAX_COMPRESSED (src/lib/parser/extract-zip.ts).
export const MAX_BLOB_COMPRESSED = 10 * 1024 * 1024; // 10 MB
export const MAX_BLOB_DECOMPRESSED = 50 * 1024 * 1024; // 50 MB

// A game's parsed blob, read from R2 past the blob cache, so the caller sees
// the bytes the bucket holds now. Null when the object is missing, which the
// caller answers as BLOB_MISSING.
export async function readGameBlobUncached(
	bucket: R2Bucket,
	gameId: string,
): Promise<FullGameData | null> {
	const compressed = await readBlob(
		bucket,
		`games/${gameId}.json.gz`,
		"bypass",
	);
	if (!compressed) return null;
	const decompressed = await decompressWithLimit(
		compressed,
		MAX_BLOB_DECOMPRESSED,
	);
	return JSON.parse(new TextDecoder().decode(decompressed)) as FullGameData;
}

// A multipart part that carries bytes (a File, or anything Blob-shaped).
export const isBlobLike = (v: unknown): v is Blob =>
	!!v &&
	typeof v === "object" &&
	typeof (v as { arrayBuffer?: unknown }).arrayBuffer === "function";

// Non-owner public-game read limit, signed in or not (per-IP, global via D1
// `events` table).
// Exported so the integration test pins the gate against the real cap rather
// than a copy of the number — same reason tournament/limits.ts exports its own.
export const ANON_READS_PER_HOUR = 200;

// The anon_read budget, measured against ANON_READS_PER_HOUR. The public
// lists spend it through enforceReadRateLimit. handleGameDetail counts the
// same bucket in its own order and answers with the same 429.
export const ANON_READ_BUDGET: ReadBudget = {
	eventType: "anon_read",
	message: "Rate limit exceeded. Try again later.",
	code: "RATE_LIMIT",
};

// Per-user PATCH limit on visibility toggles. Generous — one toggle per
// minute for an hour straight is well past human use.
const PER_USER_PATCH_PER_HOUR = 60;

// Per-user PATCH limit on uploader corrections. Tighter than the toggle
// budget above because this branch reads and decompresses the game's blob
// from R2 to validate the pick, where the other PATCH fields are D1-only.
// Still far past human use — a save has one uploader to get right.
export const PER_USER_UPLOADER_CHANGE_PER_HOUR = 20;

// Save-download limits. Per-user is the meaningful signal (auth required);
// per-IP is a backstop for one user spamming from one IP.
const PER_USER_DOWNLOADS_PER_HOUR = 50;
const PER_IP_DOWNLOADS_PER_HOUR = 100;

// User agents we treat as link-preview scrapers and exempt from anon read
// rate-limiting. Trivially spoofable, but the data is public — this is
// availability defense, not security. Match by case-insensitive prefix.
const SCRAPER_UA_PREFIXES = [
	"discordbot/",
	"slackbot-linkexpanding",
	"slackbot/",
	"twitterbot/",
	"facebookexternalhit/",
	"linkedinbot/",
	"telegrambot",
	"whatsapp/",
];

export function isScraperUA(ua: string | null): boolean {
	if (!ua) return false;
	const lower = ua.toLowerCase();
	return SCRAPER_UA_PREFIXES.some((p) => lower.startsWith(p));
}

// D1 caps bound parameters at 100 per query (much tighter than standalone
// SQLite's 999). Multi-row INSERTs chunked so N_rows × N_cols ≤ 99 to
// leave headroom, all bundled into one db.batch() call so an upload/reindex
// remains a single transaction. Each *_COLS below MUST equal the length of the
// `columns` array its builder binds — if they drift, chunks overshoot the param
// cap and every insert fails with "too many SQL variables", which fails the
// whole batch and so the whole upload.
const D1_MAX_PARAMS = 99;
const GPT_COLS = 34; // 3 keys + 14 yields × 2 + military_power + legitimacy + points
const GPT_ROWS_PER_INSERT = Math.floor(D1_MAX_PARAMS / GPT_COLS); // 2
const TECH_LAW_ROWS_PER_INSERT = Math.floor(D1_MAX_PARAMS / 4); // 24
const FAMILY_CITY_COLS = 5; // game_id, player_index, family_class, cities, first_founded_turn
const FAMILY_CITY_ROWS_PER_INSERT = Math.floor(
	D1_MAX_PARAMS / FAMILY_CITY_COLS,
); // 19
const LEADER_REIGN_COLS = 5; // game_id, player_index, character_xml_id, archetype, start_turn
const LEADER_REIGN_ROWS_PER_INSERT = Math.floor(
	D1_MAX_PARAMS / LEADER_REIGN_COLS,
); // 19
const TECH_DRAW_COLS = 5; // game_id, player_index, tech, drawn, taken
const TECH_DRAW_ROWS_PER_INSERT = Math.floor(D1_MAX_PARAMS / TECH_DRAW_COLS); // 19
const PROMOTION_PICK_COLS = 5; // game_id, player_index, unit_type, promotion, units
const PROMOTION_PICK_ROWS_PER_INSERT = Math.floor(
	D1_MAX_PARAMS / PROMOTION_PICK_COLS,
); // 19
const MERCENARY_EVENT_COLS = 8; // game_id, player_index, event, slot, turn, taken, unit_type, units
const MERCENARY_EVENT_ROWS_PER_INSERT = Math.floor(
	D1_MAX_PARAMS / MERCENARY_EVENT_COLS,
); // 12

// ---------- Rate limit checks (D1 events table) ----------

// Count `events` rows with the given event_type in the last hour, optionally
// filtered by user_id or ip_address. Used for per-user / per-IP / global rate
// limits over the event types in the allowlist below.
//
// `event_type` is a fixed allowlist rather than free-form to keep the SQL
// safely parameterized (event_type can't be a bind parameter — it's part
// of the WHERE clause structure — but the allowlist closes the injection
// path while still letting all callers share one query shape).
//
// An array, with the type derived from it, so rate-limits-doc.test.ts can
// check that the rate-limit table in docs/api-reference.md has a row for each.
export const RATE_LIMITED_EVENT_TYPES = [
	"upload",
	"reimport",
	"visibility_change",
	"uploader_change",
	"download",
	"anon_read",
	"tournament_admin",
	"tournament_view",
	"tournament_list_view",
	"tournament_link_view",
	"tournament_create",
	"tournament_export",
	"tournament_schedule",
	"tournament_prediction",
	"global_stats_view",
	"ad_hoc_query_view",
	"season_view",
	"home_summary_view",
	"user_search",
	"user_search_public",
	"slug_claim_attempt",
	"challenge_view",
	"challenge_link_view",
	"challenge_create",
	"screenshot_upload_attempt",
	"screenshot_view",
	"screenshot_report",
	"article_image_upload_attempt",
	"article_export",
	"article_report",
	"og_card_view",
	"momentum_summary_view",
	"game_list_view",
	"map_picture_view",
	"discord_ask",
] as const;
export type RateLimitedEventType = (typeof RATE_LIMITED_EVENT_TYPES)[number];

// Upload rate limits cover both first-time uploads and re-imports — both
// hit the same R2 puts + D1 batch, so they cost the same.
const UPLOAD_EVENT_TYPES = ["upload", "reimport"] as const;

// `db` is deliberately a real `D1Database`, not `QueryableD1`: EVENTS_DB is
// the only handle that satisfies it, so passing a replica-eligible SHARE_DB
// session here fails to compile instead of silently under-counting. See d1.ts.
export async function countEventsSince(
	db: D1Database,
	eventType: RateLimitedEventType | readonly RateLimitedEventType[],
	column: "user_id" | "ip_address" | null,
	value: string | null,
): Promise<number> {
	const types: RateLimitedEventType[] = Array.isArray(eventType)
		? [...eventType]
		: [eventType as RateLimitedEventType];
	const placeholders = types.map(() => "?").join(", ");
	const where = column
		? `${column} = ? AND event_type IN (${placeholders}) AND created_at > datetime('now', '-1 hour')`
		: `event_type IN (${placeholders}) AND created_at > datetime('now', '-1 hour')`;
	const stmt = db.prepare(
		`SELECT COUNT(*) as count FROM events WHERE ${where}`,
	);
	const result = await (column && value !== null
		? stmt.bind(value, ...types).first<{ count: number }>()
		: stmt.bind(...types).first<{ count: number }>());
	return result?.count ?? 0;
}

// Strip Steam/GOG/Epic OnlineIDs from a parsed FullGameData blob before
// returning it to anonymous viewers. The owner clicked Make Public on
// their own game; opponents' platform IDs are not theirs to publish.
//
// `player_name` is intentionally preserved — it's the in-game identity
// used to discuss who won. `online_id` is the cross-platform tracking
// surface and is the only field we strip.
//
// Deep walk by design: most of FullGameData is typed as `v.unknown()` /
// `v.array(v.unknown())` in schemas/game.ts (player_history, player_nations,
// game_religions, current_laws, completed_techs, map_tiles, etc. — opaque
// parser payloads round-tripped to R2). Today only `player_roster` carries
// `online_id`, but a future parser version that lands the field anywhere
// else would silently leak past a roster-only sweep. The walk preserves
// the input subtree by reference whenever no rewrite happens, so unchanged
// branches don't allocate.
function stripOnlineIds(blob: unknown): unknown {
	return stripOnlineIdsDeep(blob);
}

function stripOnlineIdsDeep(node: unknown): unknown {
	if (Array.isArray(node)) {
		let changed = false;
		const out: unknown[] = new Array(node.length);
		for (let i = 0; i < node.length; i++) {
			const next = stripOnlineIdsDeep(node[i]);
			if (next !== node[i]) changed = true;
			out[i] = next;
		}
		return changed ? out : node;
	}
	if (node !== null && typeof node === "object") {
		const obj = node as Record<string, unknown>;
		let changed = false;
		const out: Record<string, unknown> = {};
		for (const key of Object.keys(obj)) {
			const value = obj[key];
			if (key === "online_id" && value !== null) {
				out[key] = null;
				changed = true;
			} else {
				const next = stripOnlineIdsDeep(value);
				if (next !== value) changed = true;
				out[key] = next;
			}
		}
		return changed ? out : node;
	}
	return node;
}

// ---------- Save-download filename helpers ----------

// Sanitize a user-supplied game_name into a filesystem-safe filename for
// the Content-Disposition header. Keeps printable Unicode (so non-ASCII
// names like "Caesar Civil War" survive into the filename* UTF-8 form),
// strips path separators and control chars, collapses whitespace, trims
// to a sensible length. Falls back to the gameId on null/empty/all-junk.
export function buildSaveFilename(name: string | null, gameId: string): string {
	if (!name) return `${gameId}.zip`;
	// Strip path separators, drive colons, quotes, control chars, and shell
	// glob metacharacters. Replace runs of whitespace with a single space.
	const cleaned = name
		// eslint-disable-next-line no-control-regex
		.replace(/[\x00-\x1f\x7f/\\:*?"<>|]/g, " ")
		.replace(/\s+/g, " ")
		.trim()
		.replace(/^[.\s]+|[.\s]+$/g, ""); // strip leading/trailing dots+spaces (Windows hates them)
	if (!cleaned) return `${gameId}.zip`;
	// 120 chars + ".zip" stays under the typical filesystem 255-char limit
	// even with UTF-8 multi-byte expansion.
	const truncated = cleaned.length > 120 ? cleaned.slice(0, 120) : cleaned;
	return `${truncated}.zip`;
}

// Build an RFC 6266 Content-Disposition value with both an ASCII fallback
// and a UTF-8 form. Browsers prefer `filename*=UTF-8''...`; older clients
// fall back to plain `filename="..."`.
function buildContentDisposition(filename: string): string {
	// ASCII fallback: replace any non-ASCII char with '_' so the quoted
	// `filename` value stays in the latin-1 character set HTTP headers
	// historically allowed. Modern browsers ignore this when filename* is
	// present; it's a safety net for clients that don't speak RFC 5987.
	// eslint-disable-next-line no-control-regex
	const ascii = filename.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "");
	const encoded = encodeURIComponent(filename);
	return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

// ---------- Helpers for D1 inserts ----------

function chunked<T>(arr: T[], size: number): T[][] {
	const out: T[][] = [];
	for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
	return out;
}

// Build a multi-row INSERT statement: `INSERT INTO t (c1,c2) VALUES (?,?), (?,?), ...`
function buildMultiRowInsert(
	table: string,
	columns: string[],
	rowCount: number,
): string {
	const placeholders = `(${columns.map(() => "?").join(",")})`;
	const valuesClause = Array(rowCount).fill(placeholders).join(", ");
	return `INSERT INTO ${table} (${columns.join(",")}) VALUES ${valuesClause}`;
}

// The audit row for a dedup hit that still did something — relinked a
// tournament match or rescored a challenge run against the save already on
// file. The storage side was a no-op, so this is the only record of it.
async function auditDedupRelink(
	env: GamesEnv,
	gameId: string,
	userId: string,
	ip: string | null,
	metadata: Record<string, unknown>,
): Promise<void> {
	try {
		await env.EVENTS_DB.prepare(
			`INSERT INTO events (event_type, game_id, user_id, ip_address, metadata)
			 VALUES (?, ?, ?, ?, ?)`,
		)
			.bind("upload", gameId, userId, ip, JSON.stringify(metadata))
			.run();
	} catch (e) {
		logError("audit_event_log_failed", e, {
			event_type: "upload",
			game_id: gameId,
		});
	}
}

// The 409 a game writer returns for a run on an open challenge.
function openChallengeRunResponse(cors: Record<string, string>): Response {
	return errorResponse(
		"Game is a run on an open challenge",
		409,
		cors,
		"LINKED_TO_OPEN_CHALLENGE",
	);
}

// A challenge map or run parsed before CHALLENGE_MIN_PARSER_VERSION — a tab
// left open across a deploy — would be scored on fields it doesn't carry
// (see the constant), and the verdict is persisted; refuse it instead.
export function staleParserResponse(
	parserVersion: string,
	cors: Record<string, string>,
): Response | null {
	if (compareSemver(parserVersion, CHALLENGE_MIN_PARSER_VERSION) >= 0) {
		return null;
	}
	return errorResponse(
		`This save was parsed by an older Per-Ankh (${parserVersion}); reload the page and upload it again.`,
		400,
		cors,
		"STALE_PARSER",
	);
}

// ---------- Field extractors (FullGameData → DB rows) ----------

interface GameRowInputs {
	gameId: string;
	userId: string;
	blob: FullGameData;
	fileHash: string;
	blobSize: number;
	uploaderIndex: number | null;
	// On first upload, the user's Personal (is_default=1) collection_id
	// resolved by the caller. On re-import, the existing row's collection_id
	// (preserved across the REPLACE so manual moves aren't clobbered).
	collectionId: number | null;
	// Re-import overrides — preserve the existing row's URL-stable fields
	// instead of resetting them from defaults.
	createdAtOverride?: string;
	isPublicOverride?: boolean;
	// On re-import, preserve the owner's renamed title across the
	// INSERT OR REPLACE. NULL is a valid value (never renamed).
	displayNameOverride?: string | null;
}

// The two games-row columns that depend on which player the uploader was.
// In observer mode (uploaderIndex === null) both are NULL — the uploader has
// no claim on the game's outcome — and user_won stays NULL on a save that
// records no winner at all, which is distinct from "played and lost".
//
// Every Worker writer of the two columns calls this, so a pick means the same
// thing however it arrives. The CLI's set-uploader mirrors it by hand
// (scripts/admin/commands/games.ts). This function's callers live in this
// file, so it stays module-private.
function deriveUploaderColumns(
	roster: PlayerRosterEntry[],
	winner: WinnerRecord | null | undefined,
	uploaderIndex: number | null,
): { userNation: string | null; userWon: boolean | null } {
	if (uploaderIndex === null) return { userNation: null, userWon: null };
	const uploader = roster.find((p) => p.player_index === uploaderIndex);
	return {
		userNation: uploader?.nation ?? null,
		// A win is per team, so the uploader won if any seat on the winning
		// team is theirs — not only if they are the representative seat the
		// blob resolved (#384).
		userWon: winner ? winningSeats(winner, roster).has(uploaderIndex) : null,
	};
}

function buildGameRow(inp: GameRowInputs): {
	sql: string;
	bindings: unknown[];
} {
	const {
		gameId,
		userId,
		blob,
		fileHash,
		blobSize,
		uploaderIndex,
		collectionId,
		createdAtOverride,
		isPublicOverride,
		displayNameOverride,
	} = inp;
	const md = blob.match_metadata;
	const gd = blob.game_details as {
		winner_name: string | null;
		winner_civilization: string | null;
	};
	const winner = md.winner;
	const victoryType = winner?.victory_type ?? null;

	// The AI-aggression setting, from the setup bag that replaced the
	// `opponent_level` field in PARSER_VERSION 2.28.0. The column is unchanged;
	// a blob below 2.28.0 carries no bag and writes null, the same value it
	// wrote for a save that never set the attribute.
	const opponentLevel = md.setup_parameters?.OpponentLevel ?? null;
	// Turn style, from the same bag. The admin reindex writes it through the
	// same reader, so a backfill and an upload agree.
	const turnStyle = blobTurnStyle(blob);

	const roster = blob.player_roster as PlayerRosterEntry[];
	const { userNation, userWon } = deriveUploaderColumns(
		roster,
		winner,
		uploaderIndex,
	);

	// isPublicOverride is always supplied by the upload handler now: the
	// preserved value on re-import, the uploader's default-visibility
	// preference on first upload. The `=== undefined ? 0` arm only guards
	// hypothetical callers that omit it (none today) — fall back to private.
	const isPublic =
		isPublicOverride === undefined ? 0 : isPublicOverride ? 1 : 0;

	// On re-import, REPLACE the games row (cascades child deletes), preserve
	// created_at, is_public, collection_id, and the owner's renamed
	// display_name, and bump updated_at to now. On first upload, rely on
	// column defaults for created_at/updated_at; is_public comes from the
	// uploader's preference (isPublicOverride); collection_id is the user's
	// Personal default; display_name is NULL.
	if (createdAtOverride !== undefined) {
		return {
			sql: `INSERT OR REPLACE INTO games (
				game_id, user_id, xml_game_id, total_turns, file_hash,
				game_name, save_date, map_size, map_class, game_mode,
				difficulty, opponent_level, turn_style,
				winner_nation, winner_name, victory_type,
				user_nation, user_won,
				is_public,
				blob_version, blob_size_bytes, parser_version,
				collection_id,
				display_name,
				created_at, updated_at
			) VALUES (?,?,?,?,?, ?,?,?,?,?, ?,?,?, ?,?,?, ?,?, ?, ?,?,?, ?, ?, ?, datetime('now'))`,
			bindings: [
				gameId,
				userId,
				md.xml_game_id,
				md.total_turns,
				fileHash,
				md.game_name,
				md.save_date,
				md.map_size,
				md.map_class,
				md.game_mode,
				md.difficulty,
				opponentLevel,
				turnStyle,
				gd.winner_civilization,
				gd.winner_name,
				victoryType,
				userNation,
				userWon === null ? null : userWon ? 1 : 0,
				isPublic,
				blob.version,
				blobSize,
				blob.parser_version,
				collectionId,
				displayNameOverride ?? null,
				createdAtOverride,
			],
		};
	}

	return {
		sql: `INSERT INTO games (
			game_id, user_id, xml_game_id, total_turns, file_hash,
			game_name, save_date, map_size, map_class, game_mode,
			difficulty, opponent_level, turn_style,
			winner_nation, winner_name, victory_type,
			user_nation, user_won,
			is_public,
			blob_version, blob_size_bytes, parser_version,
			collection_id
		) VALUES (?,?,?,?,?, ?,?,?,?,?, ?,?,?, ?,?,?, ?,?, ?, ?,?,?, ?)`,
		bindings: [
			gameId,
			userId,
			md.xml_game_id,
			md.total_turns,
			fileHash,
			md.game_name,
			md.save_date,
			md.map_size,
			md.map_class,
			md.game_mode,
			md.difficulty,
			opponentLevel,
			turnStyle,
			gd.winner_civilization,
			gd.winner_name,
			victoryType,
			userNation,
			userWon === null ? null : userWon ? 1 : 0,
			isPublic,
			blob.version,
			blobSize,
			blob.parser_version,
			collectionId,
		],
	};
}

interface SummaryRowInputs {
	gameId: string;
	blob: FullGameData;
	uploaderIndex: number | null;
}

// Insert one row per roster entry. 29 columns × 1 row = 29 binds per stmt,
// well under D1's 100-param cap. All statements bundle into the same
// db.batch() call as the rest of the upload writes (single transaction).
function buildSummaryStatements(
	db: QueryableD1,
	inp: SummaryRowInputs,
): D1PreparedStatement[] {
	const { gameId, blob, uploaderIndex } = inp;
	const roster = blob.player_roster as PlayerRosterEntry[];
	// Every seat on the winning team, not just the one the blob resolved — a
	// 2v2's other winner is a winner (#384). Derived here rather than passed
	// in so the upload path and the reindex path cannot disagree.
	const winners = winningSeats(blob.match_metadata.winner, roster);
	const ctx = buildSummaryGameContext(blob);

	const stmt = db.prepare(
		`INSERT INTO player_summaries (
			game_id, player_index, player_name, nation, family_classes,
			capital_family_class,
			is_human, is_uploader,
			starting_ruler_archetype, starting_ruler_traits,
			starting_ruler_reign_turns, succession_count,
			final_points, final_military_power, final_legitimacy,
			cities_total, cities_founded, best_culture_level,
			techs_completed, laws_count,
			fifth_city_turn, tenth_city_turn, fourth_law_turn, seventh_law_turn,
			is_winner, vp_margin, online_id,
			turn_position, turn_position_count
		) VALUES (?,?,?,?,?, ?, ?,?, ?,?,?,?, ?,?,?,?,?,?, ?,?, ?,?,?,?, ?,?, ?, ?,?)`,
	);

	return roster.map((p) => {
		const s = derivePlayerSummary(blob, p, ctx);
		return stmt.bind(
			gameId,
			p.player_index,
			p.player_name,
			p.nation,
			s.family_classes,
			s.capital_family_class,
			p.is_human ? 1 : 0,
			uploaderIndex !== null && p.player_index === uploaderIndex ? 1 : 0,
			s.starting_ruler_archetype,
			s.starting_ruler_traits,
			s.starting_ruler_reign_turns,
			s.succession_count,
			s.final_points,
			s.final_military_power,
			s.final_legitimacy,
			s.cities_total,
			s.cities_founded,
			s.best_culture_level,
			s.techs_completed,
			s.laws_count,
			s.fifth_city_turn,
			s.tenth_city_turn,
			s.fourth_law_turn,
			s.seventh_law_turn,
			winners.has(p.player_index) ? 1 : 0,
			s.vp_margin,
			// The seat's multiplayer online id — linking data for the
			// played-games leaderboard (matched against user_online_ids),
			// never exposed via any API response.
			p.online_id ?? null,
			s.turn_position,
			s.turn_position_count,
		);
	});
}

// game_player_turn: build chunked multi-row INSERTs from yield_history +
// player_history.
//
// Wire shapes (src/lib/types/):
//   YieldHistory      = { player_id, yield_type, data: YieldDataPoint[] }
//   YieldDataPoint    = { turn, rate, cumulative }   ← both columns per point
//   PlayerHistory     = { player_id, history: PlayerHistoryPoint[] }
//   PlayerHistoryPoint= { turn, points, military_power, legitimacy }
//   YieldPriceEntry   = { turn, yield_type, price }   ← the GDP basket's prices
//
// Pivot into rows keyed by (player_index, turn). Each yield entry fills two
// columns per turn (rate → *_per_turn, cumulative → *_cumulative). Each
// player_history point fills points (per-turn victory points) +
// military_power + legitimacy.
//
// Yield name mapping: XML `YIELD_FOOD` → `food` → columns `food_per_turn`
// and `food_cumulative`.
//
// GDP is the one derived column here: the save does not report it, so it is
// priced from yield_price_history against the rates above, through the same
// module the Economy tab charts from (src/lib/game-detail/gdp-basket.ts) so a
// game page and that game's record can't disagree. gdp_cumulative is the
// running sum of the rate — GDP is a flow, so its total is lifetime output and
// never a stockpile.
function buildGamePlayerTurnStatements(
	db: QueryableD1,
	gameId: string,
	blob: FullGameData,
): D1PreparedStatement[] {
	type Row = Record<string, number | null>;
	const rowsByKey = new Map<string, Row>();

	const ensureRow = (playerIdx: number, turn: number): Row => {
		const key = `${playerIdx}:${turn}`;
		let row = rowsByKey.get(key);
		if (!row) {
			row = { player_index: playerIdx, turn };
			rowsByKey.set(key, row);
		}
		return row;
	};

	const yieldHistory = blob.yield_history as Array<{
		player_id: number;
		yield_type: string;
		data: Array<{
			turn: number;
			rate: number | null;
			cumulative: number | null;
		}>;
	}>;

	for (const entry of yieldHistory) {
		const yieldName = entry.yield_type.replace(/^YIELD_/, "").toLowerCase();
		const perTurnCol = `${yieldName}_per_turn`;
		const cumulativeCol = `${yieldName}_cumulative`;
		for (const point of entry.data) {
			const row = ensureRow(entry.player_id, point.turn);
			if (point.rate !== null) row[perTurnCol] = point.rate;
			if (point.cumulative !== null) row[cumulativeCol] = point.cumulative;
		}
	}

	const playerHistory = blob.player_history as Array<{
		player_id: number;
		history: Array<{
			turn: number;
			points: number | null;
			military_power: number | null;
			legitimacy: number | null;
		}>;
	}>;

	for (const entry of playerHistory) {
		for (const point of entry.history) {
			const row = ensureRow(entry.player_id, point.turn);
			if (point.points !== null) row.points = point.points;
			if (point.military_power !== null)
				row.military_power = point.military_power;
			if (point.legitimacy !== null) row.legitimacy = point.legitimacy;
		}
	}

	if (rowsByKey.size === 0) return [];

	// ── GDP, priced per player from the rates already pivoted above.
	//
	// A game whose save recorded no prices gets no GDP at all rather than a
	// curve priced at some assumed base: NULL means "not known here", and a
	// reader that treats it as zero would be inventing a claim about the game.
	const priceCurves = pricesByTurn(
		(blob.yield_price_history ?? []) as PricePoint[],
		Math.max(0, ...[...rowsByKey.values()].map((r) => Number(r.turn))),
	);
	if (priceCurves.size > 0) {
		// Per player, in turn order, so the running sum is a running sum.
		const byPlayer = new Map<number, Row[]>();
		for (const row of rowsByKey.values()) {
			const idx = Number(row.player_index);
			const list = byPlayer.get(idx);
			if (list) list.push(row);
			else byPlayer.set(idx, [row]);
		}
		for (const rows of byPlayer.values()) {
			rows.sort((a, b) => Number(a.turn) - Number(b.turn));
			let running = 0;
			for (const row of rows) {
				const turn = Number(row.turn);
				const gdp = gdpForTurn(
					turn,
					(yieldType) => {
						const col = `${yieldType.replace(/^YIELD_/, "").toLowerCase()}_per_turn`;
						const v = row[col];
						return typeof v === "number" ? v : undefined;
					},
					priceCurves,
				);
				running += gdp;
				row.gdp_per_turn = gdp;
				row.gdp_cumulative = running;
			}
		}
	}

	// Momentum: score the fitted win-probability model for finished duels —
	// exactly two humans, known winner — and attach p to each player's turn
	// rows (p and 1 − p; the model is antisymmetric by construction). Left
	// NULL for everything else, which is what the feed's fallback keys on.
	const roster = (blob.player_roster ?? []) as Array<{
		player_index: number;
		is_human?: boolean;
	}>;
	const humans = twoHumanSeats(roster);
	const winner = (
		blob.match_metadata as
			{ winner?: { winner_player_xml_id?: number | null } | null } | undefined
	)?.winner?.winner_player_xml_id;
	const finalTurn = (blob.game_details as { total_turns?: number } | undefined)
		?.total_turns;
	if (humans && winner != null && finalTurn != null) {
		const curve = momentumCurve({
			a: humans[0].player_index,
			b: humans[1].player_index,
			finalTurn,
			yieldHistory: yieldHistory,
			playerHistory: blob.player_history as never,
		});
		if (curve) {
			for (const pt of curve.points) {
				const rowA = ensureRow(humans[0].player_index, pt.turn);
				rowA.momentum = Math.round(pt.p * 1000) / 1000;
				rowA.momentum_version = MOMENTUM_MODEL_VERSION;
				const rowB = ensureRow(humans[1].player_index, pt.turn);
				rowB.momentum = Math.round((1 - pt.p) * 1000) / 1000;
				rowB.momentum_version = MOMENTUM_MODEL_VERSION;
			}
		}
	}

	// Stable column order matches table definition.
	const columns = [
		"game_id",
		"player_index",
		"turn",
		"food_per_turn",
		"food_cumulative",
		"growth_per_turn",
		"growth_cumulative",
		"science_per_turn",
		"science_cumulative",
		"culture_per_turn",
		"culture_cumulative",
		"civics_per_turn",
		"civics_cumulative",
		"training_per_turn",
		"training_cumulative",
		"money_per_turn",
		"money_cumulative",
		"orders_per_turn",
		"orders_cumulative",
		"happiness_per_turn",
		"happiness_cumulative",
		"discontent_per_turn",
		"discontent_cumulative",
		"iron_per_turn",
		"iron_cumulative",
		"stone_per_turn",
		"stone_cumulative",
		"wood_per_turn",
		"wood_cumulative",
		"maintenance_per_turn",
		"maintenance_cumulative",
		"military_power",
		"legitimacy",
		"points",
		"gdp_per_turn",
		"gdp_cumulative",
		"momentum",
		"momentum_version",
	];

	const allRows = Array.from(rowsByKey.values());
	const statements: D1PreparedStatement[] = [];

	for (const chunk of chunked(allRows, GPT_ROWS_PER_INSERT)) {
		const sql = buildMultiRowInsert("game_player_turn", columns, chunk.length);
		const bindings: unknown[] = [];
		for (const row of chunk) {
			for (const col of columns) {
				if (col === "game_id") bindings.push(gameId);
				else bindings.push(row[col] ?? null);
			}
		}
		statements.push(db.prepare(sql).bind(...bindings));
	}

	return statements;
}

// Per-(player, family class) city footprint: how many of the player's
// end-of-game cities that class holds, and when the player founded their first
// one. Cities are keyed on owner_player_xml_id so a mirror match doesn't credit
// one side with the other's; a city with no family (unassigned or pre-2.6.0
// blob) simply doesn't contribute.
//
// Human seats only. The stats layer reads these rows through a
// `ps.is_human = 1` join (loadFamilyCities in stats/aggregate.ts), so an AI's
// families are rows nothing can ever read — and with up to three per seat, the
// AI seats of an ordinary vs-AI save are also what would carry the insert past
// D1's parameter cap.
//
// `first_founded_turn` deliberately counts only cities this player founded
// (first_owner_player_xml_id). A captured city keeps the turn its *original*
// owner founded it, so counting captures would date a family to a turn the
// player had nothing to do with — measured at 0.8% of rows, and enough to flip
// the founding order for 1.4% of players. A family that only ever arrived by
// conquest therefore has no founding turn, which is the honest answer for a
// stat about founding order.
function buildFamilyCityStatements(
	db: QueryableD1,
	gameId: string,
	blob: FullGameData,
): D1PreparedStatement[] {
	const cityStats = blob.city_statistics as {
		cities?: Array<{
			owner_player_xml_id: number | null;
			first_owner_player_xml_id: number | null;
			family_class: string | null;
			founded_turn: number | null;
		}>;
	};
	const cities = cityStats?.cities;
	if (!Array.isArray(cities) || cities.length === 0) return [];

	const humanIndexes = new Set(
		(blob.player_roster as PlayerRosterEntry[])
			.filter((p) => p.is_human)
			.map((p) => p.player_index),
	);

	// key = `${player_index}|${family_class}`
	const tally = new Map<
		string,
		{
			player: number;
			familyClass: string;
			cities: number;
			firstTurn: number | null;
		}
	>();
	for (const c of cities) {
		if (c.owner_player_xml_id == null || !c.family_class) continue;
		if (!humanIndexes.has(c.owner_player_xml_id)) continue;
		const key = `${c.owner_player_xml_id}|${c.family_class}`;
		const e = tally.get(key) ?? {
			player: c.owner_player_xml_id,
			familyClass: c.family_class,
			cities: 0,
			firstTurn: null,
		};
		e.cities += 1;
		if (
			c.first_owner_player_xml_id === c.owner_player_xml_id &&
			c.founded_turn != null &&
			(e.firstTurn === null || c.founded_turn < e.firstTurn)
		) {
			e.firstTurn = c.founded_turn;
		}
		tally.set(key, e);
	}
	if (tally.size === 0) return [];

	const columns = [
		"game_id",
		"player_index",
		"family_class",
		"cities",
		"first_founded_turn",
	];
	const statements: D1PreparedStatement[] = [];
	for (const chunk of chunked(
		[...tally.values()],
		FAMILY_CITY_ROWS_PER_INSERT,
	)) {
		const sql = buildMultiRowInsert(
			"player_family_cities",
			columns,
			chunk.length,
		);
		const bindings: unknown[] = [];
		for (const e of chunk) {
			bindings.push(gameId, e.player, e.familyClass, e.cities, e.firstTurn);
		}
		statements.push(db.prepare(sql).bind(...bindings));
	}
	return statements;
}

// Every leader who held a seat's throne, with the turn they took it — the
// succession chain the banded archetype chart reads. The derivation lives in
// derive-leader-reigns.ts.
//
// Rows for every seat, human or not, like player_summaries: the readers filter
// on is_human through the join, and a reindex that dropped the AI seats would
// have to re-derive them the day a chart wants an opponent's chain.
function buildLeaderReignStatements(
	db: QueryableD1,
	gameId: string,
	blob: FullGameData,
): D1PreparedStatement[] {
	const reigns = deriveLeaderReigns(blob);
	if (reigns.length === 0) return [];

	const columns = [
		"game_id",
		"player_index",
		"character_xml_id",
		"archetype",
		"start_turn",
	];
	const statements: D1PreparedStatement[] = [];
	for (const chunk of chunked(reigns, LEADER_REIGN_ROWS_PER_INSERT)) {
		const sql = buildMultiRowInsert("leader_reigns", columns, chunk.length);
		const bindings: unknown[] = [];
		for (const r of chunk) {
			bindings.push(
				gameId,
				r.player_index,
				r.character_xml_id,
				r.archetype,
				r.start_turn,
			);
		}
		statements.push(db.prepare(sql).bind(...bindings));
	}
	return statements;
}

function buildTechEventStatements(
	db: QueryableD1,
	gameId: string,
	blob: FullGameData,
): D1PreparedStatement[] {
	// PlayerTech wire shape (src/lib/types/PlayerTech.ts):
	//   { player_id, player_name, nation, tech, completed_turn }
	// Flat list across all players.
	const techs = blob.completed_techs as Array<{
		player_id: number;
		tech: string;
		completed_turn: number;
	}>;
	if (techs.length === 0) return [];

	const columns = ["game_id", "player_index", "tech", "turn"];
	const statements: D1PreparedStatement[] = [];

	for (const chunk of chunked(techs, TECH_LAW_ROWS_PER_INSERT)) {
		const sql = buildMultiRowInsert("tech_events", columns, chunk.length);
		const bindings: unknown[] = [];
		for (const t of chunk) {
			bindings.push(gameId, t.player_id, t.tech, t.completed_turn);
		}
		statements.push(db.prepare(sql).bind(...bindings));
	}

	return statements;
}

// Tech cards dealt (TechChoiceInfo wire shape, parser 2.16.0+:
// { player_xml_id, tech, alternates }, one entry per tech taken). Counted into
// one row per seat per card. A blob without the array writes no rows.
function buildTechDrawStatements(
	db: QueryableD1,
	gameId: string,
	blob: FullGameData,
): D1PreparedStatement[] {
	const choices = blob.tech_choices ?? [];
	if (choices.length === 0) return [];

	const counts = new Map<
		string,
		{ player: number; tech: string; drawn: number; taken: number }
	>();
	const count = (player: number, tech: string, taken: number) => {
		const key = `${player}|${tech}`;
		const row = counts.get(key) ?? { player, tech, drawn: 0, taken: 0 };
		row.drawn += 1;
		row.taken += taken;
		counts.set(key, row);
	};
	for (const c of choices) {
		count(c.player_xml_id, c.tech, 1);
		for (const tech of c.alternates) count(c.player_xml_id, tech, 0);
	}

	const columns = ["game_id", "player_index", "tech", "drawn", "taken"];
	const statements: D1PreparedStatement[] = [];

	for (const chunk of chunked(
		[...counts.values()],
		TECH_DRAW_ROWS_PER_INSERT,
	)) {
		const sql = buildMultiRowInsert("tech_draws", columns, chunk.length);
		const bindings: unknown[] = [];
		for (const r of chunk) {
			bindings.push(gameId, r.player, r.tech, r.drawn, r.taken);
		}
		statements.push(db.prepare(sql).bind(...bindings));
	}

	return statements;
}

// The wonders that were enabled for this game: every baked wonder minus the
// blob's disabled list. Empty when the blob carries no list — pre-2.12.0, or a
// save with no <ImprovementDisabled> block — so those games contribute no
// eligibility rather than a wrong one. A list that is present but empty is a
// different answer: nothing was disabled, so every wonder was on the board.
function buildWonderPoolStatements(
	db: QueryableD1,
	gameId: string,
	blob: FullGameData,
): D1PreparedStatement[] {
	const disabled = (blob.game_details as { disabled_improvements?: unknown })
		?.disabled_improvements;
	if (!Array.isArray(disabled)) return [];
	const off = new Set(
		disabled.filter((d): d is string => typeof d === "string"),
	);
	const enabled = Object.keys(WONDER_CULTURE_PREREQ).filter((w) => !off.has(w));
	if (enabled.length === 0) return [];

	const statements: D1PreparedStatement[] = [];
	for (const chunk of chunked(enabled, TECH_LAW_ROWS_PER_INSERT)) {
		const sql = buildMultiRowInsert(
			"game_wonder_pool",
			["game_id", "wonder"],
			chunk.length,
		);
		const bindings: unknown[] = [];
		for (const w of chunk) bindings.push(gameId, w);
		statements.push(db.prepare(sql).bind(...bindings));
	}
	return statements;
}

// Wonder completions (PlayerWonder wire shape: { player_id, player_name,
// nation, wonder, completed_turn }). One row per wonder — a wonder is unique
// within a game, so the blob never carries the same one twice.
//
// Rows whose builder the parser couldn't resolve are dropped. It finds the
// builder by locating the wonder's improvement on the map and reading who
// owned that tile on the completion turn; when that lookup fails it falls back
// to player_id 0 with a null nation (derive/player-wonders.ts). Indexing those
// would credit whoever holds player index 0 — a real player — with someone
// else's wonder and its outcome. ~2% of wonder rows across a public-game
// sample, always landing on index 0, so the bias is systematic rather than
// noise.
function buildWonderEventStatements(
	db: QueryableD1,
	gameId: string,
	blob: FullGameData,
): D1PreparedStatement[] {
	const wonders = (
		blob.player_wonders as Array<{
			player_id: number;
			wonder: string;
			completed_turn: number;
			nation: string | null;
		}>
	)?.filter((w) => w.nation !== null);
	if (!wonders || wonders.length === 0) return [];

	const columns = ["game_id", "wonder", "player_index", "turn"];
	const statements: D1PreparedStatement[] = [];

	for (const chunk of chunked(wonders, TECH_LAW_ROWS_PER_INSERT)) {
		const sql = buildMultiRowInsert("wonder_events", columns, chunk.length);
		const bindings: unknown[] = [];
		for (const w of chunk) {
			bindings.push(gameId, w.wonder, w.player_id, w.completed_turn);
		}
		statements.push(db.prepare(sql).bind(...bindings));
	}

	return statements;
}

// Units trained (PlayerUnitProduced wire shape: { player_id, player_name,
// nation, unit_type, count }). One row per seat per unit type, which is the
// grain deriveUnitsProduced emits (src/lib/parser/derive/units-produced.ts):
// across the 116 saves in test-data/saves/ no (player, unit type) pair appears
// twice in a blob, so the primary key never collides inside one upload.
//
// The seat's nation and in-save name are dropped. player_summaries carries
// both and joins on (game_id, player_index), so repeating them here would be a
// second copy to drift.
//
// Four columns, so TECH_LAW_ROWS_PER_INSERT is the chunk — the same bound the
// wonder, tech and law inserts above take.
function buildPlayerUnitsProducedStatements(
	db: QueryableD1,
	gameId: string,
	blob: FullGameData,
): D1PreparedStatement[] {
	const produced = blob.units_produced as Array<{
		player_id: number;
		unit_type: string;
		count: number;
	}>;
	if (!produced || produced.length === 0) return [];

	const columns = ["game_id", "player_index", "unit_type", "count"];
	const statements: D1PreparedStatement[] = [];

	for (const chunk of chunked(produced, TECH_LAW_ROWS_PER_INSERT)) {
		const sql = buildMultiRowInsert(
			"player_units_produced",
			columns,
			chunk.length,
		);
		const bindings: unknown[] = [];
		for (const u of chunk) {
			bindings.push(gameId, u.player_id, u.unit_type, u.count);
		}
		statements.push(db.prepare(sql).bind(...bindings));
	}

	return statements;
}

// The effects of the promotions a new unit can be dealt.
const FIRST_PROMOTION_EFFECTS: ReadonlySet<string> = new Set(
	Object.keys(FIRST_PROMOTIONS).map((p) => PROMOTION_EFFECT_UNITS[p]),
);

// First promotions, counted into one row per seat, unit type and promotion. A
// unit counts when it has gained a level, has exactly one promotion, and was not
// given the effect of a first promotion for free (see migration 0073).
// `is_acquired` is false for a promotion the unit has been dealt and not taken.
// A blob from before parser 2.25.0 has no `unit_effects`, so its free effects
// are unknown and it writes no rows.
function buildPromotionPickStatements(
	db: QueryableD1,
	gameId: string,
	blob: FullGameData,
): D1PreparedStatement[] {
	if (!blob.unit_effects) return [];
	const hasFreePromotion = new Set(
		blob.unit_effects
			.filter((e) => FIRST_PROMOTION_EFFECTS.has(e.effect))
			.map((e) => e.unit_xml_id),
	);
	const promotionsOf = new Map<number, string[]>();
	for (const p of blob.unit_promotions ?? []) {
		if (!p.is_acquired) continue;
		const held = promotionsOf.get(p.unit_xml_id);
		if (held) held.push(p.promotion);
		else promotionsOf.set(p.unit_xml_id, [p.promotion]);
	}

	const counts = new Map<
		string,
		{ player: number; unit: string; promotion: string; units: number }
	>();
	for (const u of blob.units ?? []) {
		const promotions = promotionsOf.get(u.xml_id);
		if (u.player_xml_id == null || (u.level ?? 1) < 2) continue;
		if (promotions?.length !== 1 || hasFreePromotion.has(u.xml_id)) continue;
		const [promotion] = promotions;
		const key = `${u.player_xml_id}|${u.unit_type}|${promotion}`;
		const row = counts.get(key) ?? {
			player: u.player_xml_id,
			unit: u.unit_type,
			promotion,
			units: 0,
		};
		row.units += 1;
		counts.set(key, row);
	}
	if (counts.size === 0) return [];

	const columns = [
		"game_id",
		"player_index",
		"unit_type",
		"promotion",
		"units",
	];
	const statements: D1PreparedStatement[] = [];

	for (const chunk of chunked(
		[...counts.values()],
		PROMOTION_PICK_ROWS_PER_INSERT,
	)) {
		const sql = buildMultiRowInsert("promotion_picks", columns, chunk.length);
		const bindings: unknown[] = [];
		for (const r of chunk) {
			bindings.push(gameId, r.player, r.unit, r.promotion, r.units);
		}
		statements.push(db.prepare(sql).bind(...bindings));
	}

	return statements;
}

// Achievements earned (PlayerAchievementInfo wire shape, parser 2.32.0+:
// { player_xml_id, achievement, turn }). One row per seat per id, which is the
// grain derivePlayerAchievements emits — it merges a seat's queued and logged
// copies of an id into one row — so the primary key never collides inside one
// upload. A blob below 2.32.0 carries no array and writes no rows.
//
// Four columns, so TECH_LAW_ROWS_PER_INSERT is the chunk, as for the unit
// rows above.
function buildPlayerAchievementStatements(
	db: QueryableD1,
	gameId: string,
	blob: FullGameData,
): D1PreparedStatement[] {
	const earned = (blob.player_achievements ?? []) as Array<{
		player_xml_id: number;
		achievement: string;
		turn: number | null;
	}>;
	if (earned.length === 0) return [];

	const columns = ["game_id", "player_index", "achievement", "turn"];
	const statements: D1PreparedStatement[] = [];

	for (const chunk of chunked(earned, TECH_LAW_ROWS_PER_INSERT)) {
		const sql = buildMultiRowInsert(
			"player_achievements",
			columns,
			chunk.length,
		);
		const bindings: unknown[] = [];
		for (const a of chunk) {
			bindings.push(gameId, a.player_xml_id, a.achievement, a.turn);
		}
		statements.push(db.prepare(sql).bind(...bindings));
	}

	return statements;
}

// Mercenary events (MercenaryEventInfo wire shape, parser 2.35.0+:
// { player_xml_id, event, turn, taken, unit_type, unit_class, units }). One
// row per seat per event, except a seat that chose more than one of an event's
// accept options, which deriveMercenaryEvents emits as one row per option in
// the event's option order. `slot` numbers a seat's rows of one event from 0,
// which keeps those apart in the primary key. A blob below 2.35.0 carries no
// array and writes no rows. The blob's `unit_class` is not projected, because
// no query reads it.
//
// Eight columns, so MERCENARY_EVENT_ROWS_PER_INSERT is the chunk.
function buildMercenaryEventStatements(
	db: QueryableD1,
	gameId: string,
	blob: FullGameData,
): D1PreparedStatement[] {
	const offered = (blob.mercenary_events ?? []) as Array<{
		player_xml_id: number;
		event: string;
		turn: number;
		taken: boolean;
		unit_type: string | null;
		units: number;
	}>;
	if (offered.length === 0) return [];

	const slots = new Map<string, number>();
	const rows = offered.map((m) => {
		const key = `${m.player_xml_id}\x01${m.event}`;
		const slot = slots.get(key) ?? 0;
		slots.set(key, slot + 1);
		return { ...m, slot };
	});

	const columns = [
		"game_id",
		"player_index",
		"event",
		"slot",
		"turn",
		"taken",
		"unit_type",
		"units",
	];
	const statements: D1PreparedStatement[] = [];

	for (const chunk of chunked(rows, MERCENARY_EVENT_ROWS_PER_INSERT)) {
		const sql = buildMultiRowInsert("mercenary_events", columns, chunk.length);
		const bindings: unknown[] = [];
		for (const m of chunk) {
			bindings.push(
				gameId,
				m.player_xml_id,
				m.event,
				m.slot,
				m.turn,
				m.taken ? 1 : 0,
				m.unit_type,
				m.units,
			);
		}
		statements.push(db.prepare(sql).bind(...bindings));
	}

	return statements;
}

function buildLawEventStatements(
	db: QueryableD1,
	gameId: string,
	blob: FullGameData,
): D1PreparedStatement[] {
	// LawAdoptionHistory wire shape (src/lib/types/LawAdoptionHistory.ts):
	//   { player_id, data: LawAdoptionDataPoint[] }
	//   LawAdoptionDataPoint = { turn, law_count, law_name }
	// `law_name` is null on synthetic start/end points; filter those out
	// (only adoption events go into law_events).
	const lawHistory = blob.law_adoption_history as Array<{
		player_id: number;
		data: Array<{ turn: number; law_name: string | null }>;
	}>;

	type FlatRow = { playerIdx: number; law: string; turn: number };
	const flat: FlatRow[] = [];
	for (const entry of lawHistory) {
		for (const point of entry.data) {
			if (point.law_name === null) continue;
			flat.push({
				playerIdx: entry.player_id,
				law: point.law_name,
				turn: point.turn,
			});
		}
	}
	if (flat.length === 0) return [];

	const columns = ["game_id", "player_index", "law", "turn"];
	const statements: D1PreparedStatement[] = [];

	for (const chunk of chunked(flat, TECH_LAW_ROWS_PER_INSERT)) {
		const sql = buildMultiRowInsert("law_events", columns, chunk.length);
		const bindings: unknown[] = [];
		for (const r of chunk) {
			bindings.push(gameId, r.playerIdx, r.law, r.turn);
		}
		statements.push(db.prepare(sql).bind(...bindings));
	}

	return statements;
}

// D1 returns BOOLEAN columns as integers (0/1) — not JS booleans. Any row
// that's serialized straight back to the client must coerce, otherwise
// callers comparing with `=== true` / `=== false` silently fall through.
// Internal Worker code that compares with `=== 1` is fine and intentional.
function coerceD1Bool(v: unknown): boolean | null {
	if (v === null || v === undefined) return null;
	return v === 1 || v === true;
}

// Normalize a /v1/games row to the wire types declared in
// src/lib/api-cloud.ts `GameListItem`. Boolean columns: `user_won`,
// `is_public`. collection_id passes through (already number | null in D1).
function normalizeGameListRow(
	row: Record<string, unknown>,
): Record<string, unknown> {
	return {
		...row,
		user_won: coerceD1Bool(row.user_won),
		is_public: coerceD1Bool(row.is_public) ?? false,
	};
}

// ---------- Helpers ----------

// Resolved tournament context for an upload — populated from the form's
// tournament_match_id (and the parsed blob's slot mappings + winner). Used
// by linkTournamentMatch to stamp the match as reported. Kept structurally
// in sync with the inline literal in handleGameUpload.
interface TournamentUploadContext {
	match_id: string;
	tournament_id: string;
	tournament_name: string;
	slot_a_id: string;
	slot_b_id: string | null;
	slot_a_user_id: string | null;
	slot_b_user_id: string | null;
	// Snapshot fields written onto tournament_matches when the upload flips
	// status pending → complete (migration 0024). Captured from the live
	// slot row at SELECT time below.
	slot_a_username: string | null;
	slot_b_username: string | null;
	is_participant: boolean;
	// The match's status when the upload began, and its place in the
	// championship bracket (null for a Swiss match). Together they decide
	// whether the result can change the match it feeds (fedMatchBlockReason).
	match_status: string;
	championship_position: BracketPosition | null;
	slot_a_player_index?: number;
	slot_b_player_index?: number;
	winner_slot_id?: string;
	is_admin_override: boolean;
}

// Find-or-create the user's `{name}` collection, move the game into it and
// force it public. The shared shape behind tournament matches ("Tournament:
// {name}") and challenge runs ("Challenge #N"): both publish a save into a
// named shelf that anonymous viewers must be able to open from the event
// page. INSERT OR IGNORE keyed on (user_id, name) UNIQUE — safe to re-run.
export async function assignToNamedCollection(
	db: QueryableD1,
	gameId: string,
	userId: string,
	name: string,
): Promise<void> {
	await db
		.prepare(
			"INSERT OR IGNORE INTO collections (user_id, name, is_default) VALUES (?, ?, 0)",
		)
		.bind(userId, name)
		.run();
	const collRow = await db
		.prepare(
			"SELECT collection_id FROM collections WHERE user_id = ? AND name = ?",
		)
		.bind(userId, name)
		.first<{ collection_id: number }>();
	await db
		.prepare(
			`UPDATE games SET collection_id = ?, is_public = 1, updated_at = datetime('now')
			 WHERE game_id = ?`,
		)
		.bind(collRow?.collection_id ?? null, gameId)
		.run();
}

// Tournament-linked uploads: move the game into the user's
// `Tournament: {name}` collection (find-or-create), force is_public=TRUE,
// and stamp the match row with the result. Runs on the dedup-link path too
// (admin uploads a save that's already in their library — we still want the
// match reported).
//
// Each side-effect is wrapped in its own try/catch and logged. The upload
// is never rejected by failures here — the game row was already inserted
// (or already existed, on dedup) by the caller.
async function linkTournamentMatch(
	env: GamesEnv,
	gameId: string,
	userId: string,
	tournamentContext: TournamentUploadContext,
): Promise<void> {
	try {
		await assignToNamedCollection(
			env.SHARE_DB,
			gameId,
			userId,
			`Tournament: ${tournamentContext.tournament_name}`,
		);
	} catch (e) {
		logError("tournament_link_failed", e, {
			game_id: gameId,
			match_id: tournamentContext.match_id,
		});
	}

	// Link the upload to the match. First-upload-wins for participants
	// (the UPDATE is guarded by status='pending'); admin observer uploads
	// always override and replace the linked game. The caller's blob-parse
	// block populated slot_a/b_player_index and winner_slot_id.
	try {
		const isOverride = tournamentContext.is_admin_override;
		const winnerSlotId = tournamentContext.winner_slot_id ?? null;
		// A championship result that unseats the winner the fed match was
		// built from: the upload's pre-check refused it if that match was
		// reported, and this re-reads in case it was reported since. A
		// pending fed match is deleted with the write (fedMatchStatements).
		const position = tournamentContext.championship_position;
		let fedStatements: ReturnType<typeof fedMatchStatements> | null = null;
		if (position) {
			const blockReason = await fedMatchBlockReason(
				env,
				tournamentContext.tournament_id,
				position,
				winnerSlotId,
			);
			if (blockReason) {
				logWarn("tournament_match_link_blocked", {
					game_id: gameId,
					match_id: tournamentContext.match_id,
				});
				return;
			}
			fedStatements = fedMatchStatements(
				env,
				tournamentContext.tournament_id,
				position,
				tournamentContext.match_id,
				winnerSlotId,
			);
		}
		const results = await env.SHARE_DB.batch([
			env.SHARE_DB.prepare(
				`UPDATE tournament_matches
				   SET game_id = ?, winner_slot_id = ?, status = 'complete',
				       slot_a_player_index = ?, slot_b_player_index = ?,
				       reported_by_user_id = ?, reported_at = datetime('now'),
				       slot_a_username = ?, slot_a_user_id = ?,
				       slot_b_username = ?, slot_b_user_id = ?
				 WHERE match_id = ?
				   AND (? = 1 OR status = 'pending')
				   ${fedStatements?.guardSql ?? ""}`,
			).bind(
				gameId,
				winnerSlotId,
				tournamentContext.slot_a_player_index ?? null,
				tournamentContext.slot_b_player_index ?? null,
				userId,
				tournamentContext.slot_a_username,
				tournamentContext.slot_a_user_id,
				tournamentContext.slot_b_username,
				tournamentContext.slot_b_user_id,
				tournamentContext.match_id,
				isOverride ? 1 : 0,
				...(fedStatements?.guardBinds ?? []),
			),
			...(fedStatements ? [fedStatements.deleteStatement] : []),
		]);
		if (fedStatements) {
			await logFedMatchDeleted(
				env,
				tournamentContext.tournament_id,
				tournamentContext.match_id,
				results[1],
			);
		}
		// rowcount=0 + non-override means the match was already reported by
		// someone else. The save still lives in the uploader's library; we
		// just don't change the match link. Fits the first-upload-wins
		// semantic the spec calls for.
		if ((results[0]?.meta?.changes ?? 0) > 0) {
			await env.SHARE_DB.prepare(
				"UPDATE tournaments SET updated_at = datetime('now') WHERE tournament_id = ?",
			)
				.bind(tournamentContext.tournament_id)
				.run();
			// First report (or admin override) flipped the match to
			// non-pending. Auto-advance handles what follows: in Swiss,
			// closing the round and generating the next one; in the
			// championship, creating each match whose two feeders are now
			// decided, closing the round and completing the tournament.
			// Helper swallows its own errors so upload success is never gated
			// on it.
			await maybeAdvanceAfterMatchReport(env, tournamentContext.match_id);
		}
	} catch (e) {
		logError("tournament_match_link_failed", e, {
			game_id: gameId,
			match_id: tournamentContext.match_id,
		});
	}
}

// ---------- Handlers ----------

// Admin override for handleGameUpload. When set, the upload runs against
// `targetUserId` instead of the session user, rate limits are skipped, and
// the audit event uses event_type='admin_reimport' with `actingAdminUserId`
// stashed in metadata. Set only by handleAdminReparseUpload after
// siteAdminActor succeeds.
export interface AdminUploadOverride {
	targetUserId: string;
	actingAdminUserId: string;
	actingVia: AdminActingVia;
}

export async function handleGameUpload(
	request: Request,
	env: GamesEnv,
	ctx: ExecutionContext,
	adminOverride?: AdminUploadOverride,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);

	let userId: string;
	let sessionData: SessionData | null;
	if (adminOverride) {
		userId = adminOverride.targetUserId;
		sessionData = null;
	} else {
		const session = await sessionFromRequest(env, request);
		if (!session)
			return errorResponse("Unauthorized", 401, cors, "UNAUTHORIZED");
		userId = session.data.user_id;
		sessionData = session.data;
	}
	const ip = getClientIp(request);

	// Rate limits (per-user, per-IP, global). Counts uploads + re-imports
	// together — re-imports are the same R2/D1 work as a fresh upload.
	// Skipped on admin overrides — admin sweeps shouldn't trip user caps.
	if (!adminOverride) {
		if (
			(await countEventsSince(
				env.EVENTS_DB,
				UPLOAD_EVENT_TYPES,
				"user_id",
				userId,
			)) >= parseInt(env.PER_USER_UPLOADS_PER_HOUR)
		) {
			return errorResponse(
				"Per-user upload limit exceeded",
				429,
				cors,
				"RATE_LIMIT_USER",
			);
		}
		if (
			ip &&
			(await countEventsSince(
				env.EVENTS_DB,
				UPLOAD_EVENT_TYPES,
				"ip_address",
				ip,
			)) >= parseInt(env.PER_IP_UPLOADS_PER_HOUR)
		) {
			return errorResponse(
				"Per-IP upload limit exceeded",
				429,
				cors,
				"RATE_LIMIT_IP",
			);
		}
		if (
			(await countEventsSince(env.EVENTS_DB, UPLOAD_EVENT_TYPES, null, null)) >=
			parseInt(env.GLOBAL_UPLOADS_PER_HOUR)
		) {
			return errorResponse(
				"Global upload limit exceeded",
				429,
				cors,
				"RATE_LIMIT_GLOBAL",
			);
		}
	}

	// Parse multipart
	let form: FormData;
	try {
		form = await request.formData();
	} catch (err) {
		logWarn("multipart_parse_failed", {
			message: err instanceof Error ? err.message : "unknown",
		});
		return errorResponse("Invalid multipart body", 400, cors, "INVALID_FORM");
	}

	// FormData entries are typed as FormDataEntryValue (string | File | null).
	// In the Workers runtime File extends Blob; we duck-type since Blob is
	// the structural ancestor and `instanceof Blob` doesn't work in the
	// workers-types DOM lib subset.
	const dataPart = form.get("data");
	const savePart = form.get("save");
	const indexRaw = form.get("uploader_player_index");
	// Optional: link this upload to a tournament match. When provided, we
	// validate participation up-front (and admin override), then after the
	// main D1 batch succeeds we move the game into the user's
	// `Tournament: {name}` collection and force is_public=TRUE. The match's
	// game_id link itself is set later via the report endpoint, keeping
	// save-upload and result-reporting independent.
	const tournamentMatchIdRaw = form.get("tournament_match_id");
	// Observer-mode mapping fields. Required when an admin uploads to a match
	// they're not a participant in (uploader_player_index = null). Ignored
	// for participant uploads (mappings derived from uploader_player_index
	// + elimination). See handleGameUpload tournament block below.
	const tournamentSlotARaw = form.get("tournament_slot_a_player_index");
	const tournamentSlotBRaw = form.get("tournament_slot_b_player_index");
	// Optional: submit this upload as a run of a challenge map. The run is
	// scored server-side against the challenge's rules before anything is
	// stored; an unmet run is refused with the verdict. Accepted runs land in
	// the user's `Challenge #N` collection, forced public, with a
	// challenge_submissions row. Exclusive with tournament_match_id.
	const challengeIdRaw = form.get("challenge_id");

	if (!isBlobLike(dataPart)) {
		return errorResponse("Missing 'data' part", 400, cors, "MISSING_DATA");
	}
	if (!isBlobLike(savePart)) {
		return errorResponse("Missing 'save' part", 400, cors, "MISSING_SAVE");
	}
	if (typeof indexRaw !== "string") {
		return errorResponse(
			"Missing 'uploader_player_index' field",
			400,
			cors,
			"MISSING_INDEX",
		);
	}
	let tournamentMatchId: string | null = null;
	if (tournamentMatchIdRaw !== null) {
		if (
			typeof tournamentMatchIdRaw !== "string" ||
			!/^[A-Za-z0-9_-]{21}$/.test(tournamentMatchIdRaw)
		) {
			return errorResponse(
				"Invalid tournament_match_id",
				400,
				cors,
				"INVALID_TOURNAMENT_MATCH_ID",
			);
		}
		tournamentMatchId = tournamentMatchIdRaw;
	}
	let challengeId: string | null = null;
	if (challengeIdRaw !== null) {
		if (
			typeof challengeIdRaw !== "string" ||
			!/^[A-Za-z0-9_-]{21}$/.test(challengeIdRaw)
		) {
			return errorResponse(
				"Invalid challenge_id",
				400,
				cors,
				"INVALID_CHALLENGE_ID",
			);
		}
		if (tournamentMatchId !== null) {
			return errorResponse(
				"An upload is a tournament match or a challenge run, not both",
				400,
				cors,
				"INVALID_FORM",
			);
		}
		challengeId = challengeIdRaw;
	}
	const dataBlob = dataPart;
	const saveBlob = savePart;

	if (dataBlob.size > MAX_BLOB_COMPRESSED) {
		return errorResponse("Blob too large", 413, cors, "BLOB_TOO_LARGE");
	}
	if (saveBlob.size > MAX_COMPRESSED) {
		return errorResponse("ZIP too large", 413, cors, "ZIP_TOO_LARGE");
	}
	if (dataBlob.size === 0 || saveBlob.size === 0) {
		return errorResponse("Empty payload", 400, cors, "EMPTY_PAYLOAD");
	}

	// Tournament-link validation. We resolve match → tournament here so we
	// can fail fast (before decompression and parser work), and so we have
	// the tournament_name handy for the post-insert collection assignment.
	// Caller must be slot_a/slot_b's user_id OR a tournament_admins row.
	let tournamentContext: {
		match_id: string;
		tournament_id: string;
		tournament_name: string;
		slot_a_id: string;
		slot_b_id: string | null;
		slot_a_user_id: string | null;
		slot_b_user_id: string | null;
		// Snapshot fields (migration 0024) written onto the match row when the
		// upload flips pending → complete. Captured from the live slot row in
		// the same SELECT that drives the participant check below.
		slot_a_username: string | null;
		slot_b_username: string | null;
		// True when the caller's user_id matches either slot's user_id.
		// Drives participant-mode mapping derivation. False when caller is
		// an admin uploading on behalf of others (observer mode) — then the
		// slot_*_player_index form fields are required.
		is_participant: boolean;
		match_status: string;
		championship_position: BracketPosition | null;
		// Derived after the blob is parsed, before D1 write. Populated by
		// the slot-mapping + winner-derivation block further down.
		slot_a_player_index?: number;
		slot_b_player_index?: number;
		winner_slot_id?: string;
		// Admin observer uploads override an already-reported match. The
		// flag is set so the match UPDATE doesn't filter on status='pending'.
		is_admin_override: boolean;
	} | null = null;
	if (tournamentMatchId !== null) {
		// Admin reparse uploads can't carry a new tournament_match_id — the
		// reparse path is for refreshing an existing game's blob, not creating
		// or relinking tournament matches. Tournament linkage from the
		// original upload is preserved by the (user_id, file_hash) collision
		// branch below.
		if (adminOverride) {
			return errorResponse(
				"tournament_match_id not allowed on admin reparse",
				400,
				cors,
				"INVALID_FORM",
			);
		}
		// Authorization is the isParticipant-or-isAdmin check below; match
		// reporting is open to any logged-in participant (no beta gate).
		const match = await env.SHARE_DB.prepare(
			`SELECT m.slot_a_id, m.slot_b_id, m.status, m.match_index,
			        r.phase, r.round_number,
			        r.tournament_id, t.name AS tournament_name,
			        t.status AS tournament_status,
			        sa.user_id AS slot_a_user, sb.user_id AS slot_b_user,
			        sa.discord_username AS slot_a_username,
			        sb.discord_username AS slot_b_username
			 FROM tournament_matches m
			 JOIN tournament_rounds r ON r.round_id = m.round_id
			 JOIN tournaments t ON t.tournament_id = r.tournament_id
			 JOIN tournament_slots sa ON sa.slot_id = m.slot_a_id
			 LEFT JOIN tournament_slots sb ON sb.slot_id = m.slot_b_id
			 WHERE m.match_id = ?`,
		)
			.bind(tournamentMatchId)
			.first<{
				slot_a_id: string;
				slot_b_id: string | null;
				status: string;
				match_index: number | null;
				phase: string;
				round_number: number;
				tournament_id: string;
				tournament_name: string;
				tournament_status: string;
				slot_a_user: string | null;
				slot_b_user: string | null;
				slot_a_username: string | null;
				slot_b_username: string | null;
			}>();
		if (!match) {
			return errorResponse(
				"Tournament match not found",
				404,
				cors,
				"MATCH_NOT_FOUND",
			);
		}
		if (match.tournament_status === "complete") {
			return errorResponse(
				"Tournament is complete",
				409,
				cors,
				"TOURNAMENT_COMPLETE",
			);
		}
		const isParticipant =
			userId === match.slot_a_user || userId === match.slot_b_user;
		const isAdmin = await isTournamentAdmin(
			env,
			sessionData!,
			match.tournament_id,
		);
		if (!isParticipant && !isAdmin) {
			return errorResponse(
				"Not a participant or admin for this match",
				403,
				cors,
				"NOT_MATCH_PARTICIPANT",
			);
		}
		tournamentContext = {
			match_id: tournamentMatchId,
			tournament_id: match.tournament_id,
			tournament_name: match.tournament_name,
			slot_a_id: match.slot_a_id,
			slot_b_id: match.slot_b_id,
			slot_a_user_id: match.slot_a_user,
			slot_b_user_id: match.slot_b_user,
			slot_a_username: match.slot_a_username,
			slot_b_username: match.slot_b_username,
			// Participation drives the slot↔player mapping branch below
			// (participant claims one slot; observer maps both). Admin status
			// drives the overwrite guard in linkTournamentMatch: only admins
			// may replace a save on an already-reported match, including an
			// admin replacing the save for their own match.
			is_participant: isParticipant,
			match_status: match.status,
			championship_position:
				match.phase === "championship" && match.match_index != null
					? { round_number: match.round_number, match_index: match.match_index }
					: null,
			is_admin_override: isAdmin,
		};
	}

	// Challenge-run validation: resolve the challenge before the parser work
	// so a closed or unknown one fails fast. Same admin-reparse exclusion as
	// the tournament field — the reparse path refreshes blobs, it doesn't
	// create submissions (the existing row is restored by the re-import
	// branch below).
	let challengeContext: ChallengeUploadContext | null = null;
	if (challengeId !== null) {
		if (adminOverride) {
			return errorResponse(
				"challenge_id not allowed on admin reparse",
				400,
				cors,
				"INVALID_FORM",
			);
		}
		challengeContext = await loadChallengeForUpload(env.SHARE_DB, challengeId);
		if (!challengeContext) {
			return errorResponse(
				"Challenge not found",
				404,
				cors,
				"CHALLENGE_NOT_FOUND",
			);
		}
		// 409 like TOURNAMENT_COMPLETE — the request is well-formed; the
		// challenge's state refuses it.
		if (challengeContext.closed) {
			return errorResponse(
				`Challenge #${challengeContext.number} is closed to new runs`,
				409,
				cors,
				"CHALLENGE_CLOSED",
			);
		}
	}

	// Decompress + parse blob
	const compressedData = await dataBlob.arrayBuffer();
	let decompressed: Uint8Array;
	try {
		decompressed = await decompressWithLimit(
			compressedData,
			MAX_BLOB_DECOMPRESSED,
		);
	} catch (e) {
		logWarn("blob_decompress_failed", {
			message: e instanceof Error ? e.message : "unknown",
		});
		return errorResponse(
			"Decompressed payload too large",
			413,
			cors,
			"DECOMPRESSED_TOO_LARGE",
		);
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(new TextDecoder().decode(decompressed));
	} catch {
		return errorResponse("Invalid JSON in blob", 400, cors, "INVALID_JSON");
	}

	const validation = v.safeParse(FullGameDataSchema, parsed);
	if (!validation.success) {
		const issue = validation.issues[0];
		logWarn("blob_validation_failed", {
			message: issue?.message,
			path: issue?.path?.map((p) => String(p.key)).join(".") ?? null,
		});
		return errorResponse(
			`Blob validation: ${issue?.message ?? "unknown"}`,
			400,
			cors,
			"INVALID_BLOB",
		);
	}
	const blob = validation.output;

	// Spec §4 gate: only completed games are uploadable. `<GameOver/>` is
	// the universal completion signal across all save formats. A null
	// `winner` is acceptable — very old saves (≤ ~1.0.60668) record
	// completion via GameOver but no winner element exists in the XML.
	// The frontend's `validateCompletedGame` already enforces this; the
	// duplicate check here is defense-in-depth against a hand-crafted blob.
	// Challenge runs are the one exception: a run ends when the objectives
	// are met, not when the game does (§7 of the challenge design), and the
	// scorer below is the gate instead.
	if (!challengeContext && blob.match_metadata.game_over !== true) {
		return errorResponse(
			"Save is not a completed game — only completed games can be uploaded.",
			400,
			cors,
			"NOT_COMPLETED",
		);
	}

	// Parse + validate uploader index. JSON-encoded so we can carry the
	// `null` sentinel for observer mode (form fields are strings).
	let indexParsed: unknown;
	try {
		indexParsed = JSON.parse(indexRaw);
	} catch {
		return errorResponse(
			"uploader_player_index is not valid JSON",
			400,
			cors,
			"INVALID_INDEX_JSON",
		);
	}
	const indexValidation = v.safeParse(UploaderPlayerIndexSchema, indexParsed);
	if (!indexValidation.success) {
		return errorResponse(
			`uploader_player_index: ${indexValidation.issues[0]?.message ?? "invalid"}`,
			400,
			cors,
			"INVALID_INDEX",
		);
	}

	// If a player was named, it must reference a human in the roster.
	// `null` = observer upload, no claim on any player.
	const roster = blob.player_roster as PlayerRosterEntry[];
	const humansByIndex = new Map<number, PlayerRosterEntry>(
		roster.filter((p) => p.is_human).map((p) => [p.player_index, p]),
	);
	const uploaderIndex = indexValidation.output;
	if (uploaderIndex !== null && !humansByIndex.has(uploaderIndex)) {
		return errorResponse(
			`Player index ${uploaderIndex} not found among humans`,
			400,
			cors,
			"UNKNOWN_PLAYER_INDEX",
		);
	}

	// Challenge runs: the uploader must be sitting in the map's seat, and the
	// run must meet every objective and criterion. The verdict is computed
	// once here and persisted with the submission — the leaderboard never
	// rescores.
	let challengeVerdict: Verdict | null = null;
	if (challengeContext) {
		const stale = staleParserResponse(blob.parser_version, cors);
		if (stale) return stale;
		const seat = challengeContext.rules.setup.player_index;
		if (uploaderIndex !== seat) {
			return errorResponse(
				`A challenge run is uploaded as the map's player (seat ${seat})`,
				400,
				cors,
				"CHALLENGE_WRONG_SEAT",
			);
		}
		challengeVerdict = scoreChallenge(challengeContext.rules, asScorable(blob));
		if (!challengeVerdict.met) {
			return errorResponse(
				challengeVerdict.identity.ok
					? "This run doesn't meet the challenge yet"
					: `Not a run of this challenge's map: ${challengeVerdict.identity.reason}`,
				400,
				cors,
				"CHALLENGE_NOT_MET",
				{ verdict: challengeVerdict },
			);
		}
	}

	// Tournament slot↔player mapping + winner derivation. Done now that the
	// blob's player_roster is validated. Two modes:
	//   * Participant: caller is slot_a/slot_b's user. Mapping derived from
	//     uploader_player_index (caller's slot) + the other human in the
	//     roster by elimination.
	//   * Observer: caller is a tournament admin uploading on someone else's
	//     behalf. Both slot_*_player_index form fields required; uploader
	//     must NOT claim a slot via uploader_player_index.
	// In both modes we then check match_metadata.winner against the
	// mapping to derive winner_slot_id.
	if (tournamentContext) {
		const humans = roster.filter((p) => p.is_human);
		if (humans.length !== 2) {
			return errorResponse(
				`Tournament matches require exactly 2 humans; got ${humans.length}`,
				409,
				cors,
				"WRONG_HUMAN_COUNT",
			);
		}

		let slotAIdx: number;
		let slotBIdx: number;

		if (tournamentContext.is_participant) {
			if (uploaderIndex === null) {
				return errorResponse(
					"Participants must select their player in the upload picker",
					400,
					cors,
					"MISSING_PARTICIPANT_INDEX",
				);
			}
			const callerIsSlotA = userId === tournamentContext.slot_a_user_id;
			const otherHuman = humans.find((p) => p.player_index !== uploaderIndex);
			if (!otherHuman) {
				return errorResponse(
					"Could not identify the other human in the save",
					409,
					cors,
					"OTHER_PLAYER_MISSING",
				);
			}
			if (callerIsSlotA) {
				slotAIdx = uploaderIndex;
				slotBIdx = otherHuman.player_index;
			} else {
				slotAIdx = otherHuman.player_index;
				slotBIdx = uploaderIndex;
			}
		} else {
			// Observer mode (admin uploading)
			if (uploaderIndex !== null) {
				return errorResponse(
					"Observer uploads must have uploader_player_index = null",
					400,
					cors,
					"INVALID_OBSERVER_UPLOAD",
				);
			}
			if (
				typeof tournamentSlotARaw !== "string" ||
				typeof tournamentSlotBRaw !== "string"
			) {
				return errorResponse(
					"Observer uploads require tournament_slot_a_player_index and tournament_slot_b_player_index form fields",
					400,
					cors,
					"MISSING_SLOT_MAPPING",
				);
			}
			const parsedA = parseInt(tournamentSlotARaw, 10);
			const parsedB = parseInt(tournamentSlotBRaw, 10);
			if (
				!Number.isInteger(parsedA) ||
				!Number.isInteger(parsedB) ||
				parsedA < 0 ||
				parsedB < 0 ||
				parsedA === parsedB
			) {
				return errorResponse(
					"Invalid slot mapping (both must be distinct non-negative integers)",
					400,
					cors,
					"INVALID_SLOT_MAPPING",
				);
			}
			if (!humansByIndex.has(parsedA) || !humansByIndex.has(parsedB)) {
				return errorResponse(
					"Slot mappings must reference humans in the save's player roster",
					400,
					cors,
					"INVALID_SLOT_MAPPING",
				);
			}
			slotAIdx = parsedA;
			slotBIdx = parsedB;
		}

		// Derive winner_slot_id by matching the save's winner_player_xml_id
		// to the slot mappings. Uses the same field the regular game-detail
		// path uses to set player_summaries.is_winner.
		const winnerXmlId =
			blob.match_metadata?.winner?.winner_player_xml_id ?? null;
		if (winnerXmlId === null) {
			return errorResponse(
				"Save has no recorded winner; cannot report this match",
				409,
				cors,
				"NO_WINNER",
			);
		}
		let winnerSlotId: string | null = null;
		if (winnerXmlId === slotAIdx) winnerSlotId = tournamentContext.slot_a_id;
		else if (winnerXmlId === slotBIdx)
			winnerSlotId = tournamentContext.slot_b_id;
		if (winnerSlotId === null) {
			return errorResponse(
				`Winner (player_index ${winnerXmlId}) does not correspond to either slot — check the slot mapping`,
				409,
				cors,
				"WINNER_NOT_IN_MATCH",
			);
		}
		tournamentContext.slot_a_player_index = slotAIdx;
		tournamentContext.slot_b_player_index = slotBIdx;
		tournamentContext.winner_slot_id = winnerSlotId;

		// A result that would unseat the winner of a reported championship
		// match is refused before anything is stored. Only an upload that
		// will write the result counts: a participant's upload to a match
		// already reported changes nothing (first upload wins).
		// linkTournamentMatch checks again when it writes.
		const position = tournamentContext.championship_position;
		if (
			position &&
			(tournamentContext.is_admin_override ||
				tournamentContext.match_status === "pending")
		) {
			const blockReason = await fedMatchBlockReason(
				env,
				tournamentContext.tournament_id,
				position,
				winnerSlotId,
			);
			if (blockReason) {
				return errorResponse(blockReason, 409, cors, "DOWNSTREAM_BLOCKED");
			}
		}
	}

	// Server-side hash of the raw ZIP. Don't trust client.
	const rawZip = await saveBlob.arrayBuffer();
	const fileHash = await sha256Hex(rawZip);

	// Dedup check. A `(user_id, file_hash)` collision is one of two cases:
	//   - Same-or-older parser_version → return 409 (don't downgrade, no
	//     point overwriting with identical content).
	//   - Newer parser_version → re-import path: reuse the existing game_id
	//     so URLs stay stable, REPLACE the games row (cascades child rows),
	//     overwrite the R2 blob with the new gzipped JSON. ZIP bytes match
	//     by hash so the ZIP put is idempotent.
	const existing = await env.SHARE_DB.prepare(
		`SELECT game_id, parser_version, created_at, is_public, collection_id, display_name, user_nation
		 FROM games WHERE user_id = ? AND file_hash = ?`,
	)
		.bind(userId, fileHash)
		.first<{
			game_id: string;
			parser_version: string;
			created_at: string;
			is_public: number;
			collection_id: number | null;
			display_name: string | null;
			user_nation: string | null;
		}>();

	let isReimport = false;
	let existingCreatedAt: string | undefined;
	// is_public to write on the games row: on re-import the existing row's
	// preserved value; on first upload the uploader's default-visibility
	// preference (users.default_game_public). Threaded to buildGameRow as
	// isPublicOverride.
	let isPublicForUpload: boolean | undefined;
	let existingDisplayName: string | null | undefined;
	let existingParserVersion: string | undefined;
	let collectionId: number | null;
	let gameId: string;
	// Tournament-link IDs captured during the re-import dedup branch so the
	// batch below can restore game_id on each match after the BEFORE DELETE
	// trigger from migration 0013 nulls them out via INSERT OR REPLACE.
	let linkedMatchIds: { match_id: string }[] = [];
	// Likewise the challenge submission: ON DELETE CASCADE drops it with the
	// REPLACEd games row, so it's re-inserted inside the batch (rescored when
	// this upload is a run, verbatim otherwise).
	let existingSubmission: ChallengeSubmissionRow | null = null;
	// And the game's screenshots, with the reports filed against them — the
	// cascade takes both, nothing rebuilds either, and a re-import says
	// nothing about them (screenshots/reimport.ts). Empty on every
	// first-upload path and on a re-import of a game with no screenshots.
	let existingScreenshots: GameScreenshotState = {
		screenshots: [],
		reports: [],
	};
	// And the momentum summary: the cascade takes it too, and nothing
	// replaces a stored one, a reparse included (issue #406).
	let existingMomentumSummary: MomentumSummaryRow | null = null;
	if (existing) {
		const cmp = compareSemver(blob.parser_version, existing.parser_version);
		if (cmp <= 0) {
			// Dedup hit on the bytes. If this upload was also reporting a
			// tournament match, run the match-link side-effects against the
			// existing game_id and return success — the match-report is the
			// action the admin actually intended, even though the storage
			// side is a no-op. Without this branch the upload would 409 and
			// the match would stay pending despite the save being on file.
			if (tournamentContext) {
				await linkTournamentMatch(
					env,
					existing.game_id,
					userId,
					tournamentContext,
				);
				await auditDedupRelink(env, existing.game_id, userId, ip, {
					tournament_match_relinked: true,
					match_id: tournamentContext.match_id,
				});
				return jsonResponse(
					{
						game_id: existing.game_id,
						url: `/games/${existing.game_id}`,
						tournament_match_reported: true,
					},
					200,
					cors,
				);
			}
			// Same shape for a challenge run: the save is already on file, so
			// record (or refresh) the submission against it.
			if (challengeContext && challengeVerdict) {
				await linkChallengeSubmission(
					env.SHARE_DB,
					existing.game_id,
					userId,
					challengeContext,
					challengeVerdict,
				);
				await auditDedupRelink(env, existing.game_id, userId, ip, {
					challenge_relinked: true,
					challenge_id: challengeContext.challenge_id,
				});
				return jsonResponse(
					{
						game_id: existing.game_id,
						url: `/games/${existing.game_id}`,
						challenge_submitted: true,
					},
					200,
					cors,
				);
			}
			return jsonResponse(
				{
					error: "Duplicate",
					code: "DUPLICATE",
					existing_game_id: existing.game_id,
				},
				409,
				cors,
			);
		}
		isReimport = true;
		gameId = existing.game_id;
		existingCreatedAt = existing.created_at;
		isPublicForUpload = existing.is_public === 1;
		existingDisplayName = existing.display_name;
		existingParserVersion = existing.parser_version;
		// Preserve the user's manual collection placement across re-imports.
		// Without this the INSERT OR REPLACE would null collection_id.
		collectionId = existing.collection_id;

		// Tournament re-link guard. The BEFORE DELETE trigger from migration
		// 0013 nulls tournament_matches.game_id when the existing games row
		// is REPLACEd; an explicit UPDATE appended to the batch restores it.
		// Lock the uploader's nation against the value the match's slot
		// mapping already records — applies to all tournament-linked games,
		// including completed tournaments (the slot mapping is historical
		// record once a match is reported).
		linkedMatchIds =
			(
				await env.SHARE_DB.prepare(
					`SELECT match_id FROM tournament_matches WHERE game_id = ?`,
				)
					.bind(gameId)
					.all<{ match_id: string }>()
			).results ?? [];

		existingSubmission = await loadSubmissionForGame(env.SHARE_DB, gameId);
		existingScreenshots = await loadScreenshotsForGame(env.SHARE_DB, gameId);
		existingMomentumSummary = await loadMomentumSummaryForGame(
			env.SHARE_DB,
			gameId,
		);

		// The claim itself, read back from the flag that records it. Not
		// `existing.user_nation`, which is derived from it:
		// `deriveUploaderColumns` takes the nation off the claimed roster entry
		// (`uploader?.nation ?? null`) and `Nation` is written only
		// `if (hasNation())` (Player.cs:2453), so a claimed seat with no nation
		// stores NULL there beside a live `is_uploader` row — a claimed game the
		// guard below would read as unclaimed.
		const claimedSeat = await loadUploaderSeat(env.SHARE_DB, gameId);

		// A re-import that posts no seat on a game that records one is not an
		// observer upload — it is the claim going missing. Every reparse
		// surface reads the stored seat back out of `is_uploader` and posts it
		// verbatim (uploaderPlayerIndexSql above), so null arrives only when
		// the read failed to serve it, and writing it would null `user_nation`
		// and `user_won`, drop the `is_uploader` row, and take the game out of
		// its owner's stats corpus (`is_uploader` is the user-corpus
		// predicate, stats/aggregate.ts) and their duel record
		// (ratings/duels.ts). UNKNOWN_PLAYER_INDEX catches an index that
		// disappeared from the roster; it can't catch one that was never
		// served.
		//
		// Becoming an observer on purpose is the player picker's job
		// (uploader_player_index on PATCH /v1/games/:id), which re-derives all
		// three from the stored blob without a reparse. The tournament lock
		// below is the narrower case of the same rule — it refuses a seat
		// *changed* to a different nation, which this doesn't speak to.
		if (claimedSeat !== null && uploaderIndex === null) {
			return errorResponse(
				"This game records which player the uploader was. A reparse re-sends that seat; to upload it as an observer, change the player on the game page first.",
				409,
				cors,
				"UPLOADER_CLAIM_DROPPED",
			);
		}

		if (linkedMatchIds.length > 0) {
			const newUploaderNation =
				uploaderIndex !== null
					? (roster.find((p) => p.player_index === uploaderIndex)?.nation ??
						null)
					: null;
			if (newUploaderNation !== existing.user_nation) {
				return errorResponse(
					"Cannot change the uploader on a save linked to a tournament match. Re-pick the same player that was originally uploaded.",
					409,
					cors,
					"UPLOADER_LOCKED_TOURNAMENT",
				);
			}
		}
	} else {
		gameId = nanoid(21);
		// First upload: land in the user's Personal (is_default=1) collection.
		// Seeded in handleDiscordCallback so this lookup always returns a row
		// for an authenticated user.
		const def = await env.SHARE_DB.prepare(
			"SELECT collection_id FROM collections WHERE user_id = ? AND is_default = 1",
		)
			.bind(userId)
			.first<{ collection_id: number }>();
		collectionId = def?.collection_id ?? null;

		// First upload visibility follows the uploader's preference
		// (users.default_game_public, default TRUE). Tournament uploads are
		// forced public downstream regardless, so this only governs ordinary
		// uploads. Missing row (shouldn't happen for an authenticated user)
		// falls back to public, matching the column default.
		const pref = await env.SHARE_DB.prepare(
			"SELECT default_game_public FROM users WHERE user_id = ?",
		)
			.bind(userId)
			.first<{ default_game_public: number }>();
		isPublicForUpload = pref?.default_game_public !== 0;
	}

	// R2 keys
	const blobKey = `games/${gameId}.json.gz`;
	const zipKey = `saves/${gameId}.zip`;

	// R2 puts in parallel. Timed as one window rather than two: they overlap,
	// so summing them separately would report more R2 time than the request
	// spent (see StorageTiming.r2Ms).
	const endPuts = beginR2Op();
	try {
		await Promise.all([
			env.SHARE_BUCKET.put(blobKey, compressedData, {
				httpMetadata: {
					contentType: "application/json",
					contentEncoding: "gzip",
				},
				customMetadata: {
					user_id: userId,
					created_at: new Date().toISOString(),
				},
			}),
			env.SHARE_BUCKET.put(zipKey, rawZip, {
				httpMetadata: { contentType: "application/zip" },
				customMetadata: {
					user_id: userId,
					created_at: new Date().toISOString(),
				},
			}),
		]);
	} catch (e) {
		logError("r2_put_failed", e, { game_id: gameId });
		return errorResponse("Storage write failed", 500, cors, "R2_FAILED");
	} finally {
		endPuts();
	}

	// Evict the blob-cache entry under the version this re-import supersedes.
	// The successful case doesn't need it — the games row below takes the new
	// parser_version, which drifts the cache key so every POP misses. This is
	// for the failure path documented in the D1 batch's catch: if that batch
	// rolls back, the old row (and so the old key) stays live while R2 already
	// holds the new bytes, and the entry would otherwise shadow them.
	//
	// Outside the R2 try above and non-fatal — the bytes are already written,
	// so an eviction hiccup mustn't fail an upload that succeeded.
	if (isReimport && existingParserVersion !== undefined) {
		try {
			await invalidateBlob(blobKey, existingParserVersion);
		} catch (e) {
			logError("blob_cache_invalidate_failed", e, { game_id: gameId });
		}
	}

	// D1 inserts as a single transactional batch. On re-import the games
	// row uses INSERT OR REPLACE — REPLACE fires ON DELETE CASCADE on the
	// child tables (player_summaries, game_player_turn, tech_events,
	// law_events) so the fresh child INSERTs in this batch land into a
	// cleared slate. It reaches every other child too, including the ones no
	// blob can rebuild — restored below, after the derived rows. created_at
	// and is_public are preserved from the existing row; a first upload
	// instead seeds is_public from the uploader's default-visibility
	// preference (see isPublicForUpload).
	const gameRow = buildGameRow({
		gameId,
		userId,
		blob,
		fileHash,
		blobSize: dataBlob.size,
		uploaderIndex,
		collectionId,
		createdAtOverride: existingCreatedAt,
		isPublicOverride: isPublicForUpload,
		displayNameOverride: existingDisplayName,
	});
	const summaryStmts = buildSummaryStatements(env.SHARE_DB, {
		gameId,
		blob,
		uploaderIndex,
	});
	const gptStmts = buildGamePlayerTurnStatements(env.SHARE_DB, gameId, blob);
	const familyCityStmts = buildFamilyCityStatements(env.SHARE_DB, gameId, blob);
	const leaderReignStmts = buildLeaderReignStatements(
		env.SHARE_DB,
		gameId,
		blob,
	);
	const techStmts = buildTechEventStatements(env.SHARE_DB, gameId, blob);
	const techDrawStmts = buildTechDrawStatements(env.SHARE_DB, gameId, blob);
	const lawStmts = buildLawEventStatements(env.SHARE_DB, gameId, blob);
	const wonderStmts = [
		...buildWonderEventStatements(env.SHARE_DB, gameId, blob),
		...buildWonderPoolStatements(env.SHARE_DB, gameId, blob),
	];
	const promotionPickStmts = buildPromotionPickStatements(
		env.SHARE_DB,
		gameId,
		blob,
	);
	const unitStmts = buildPlayerUnitsProducedStatements(
		env.SHARE_DB,
		gameId,
		blob,
	);
	const achievementStmts = buildPlayerAchievementStatements(
		env.SHARE_DB,
		gameId,
		blob,
	);
	const mercenaryStmts = buildMercenaryEventStatements(
		env.SHARE_DB,
		gameId,
		blob,
	);

	const allStatements: D1PreparedStatement[] = [
		env.SHARE_DB.prepare(gameRow.sql).bind(...gameRow.bindings),
		...summaryStmts,
		...gptStmts,
		...familyCityStmts,
		...leaderReignStmts,
		...techStmts,
		...techDrawStmts,
		...lawStmts,
		...wonderStmts,
		...unitStmts,
		...promotionPickStmts,
		...achievementStmts,
		...mercenaryStmts,
	];

	// Restore tournament_matches.game_id for any matches that referenced this
	// game before the INSERT OR REPLACE nulled them via the BEFORE DELETE
	// trigger. Empty on first-upload paths and on re-imports of unlinked
	// games. Ordering within the batch guarantees the new games row exists
	// (FK target) before the UPDATE runs.
	for (const m of linkedMatchIds) {
		allStatements.push(
			env.SHARE_DB.prepare(
				`UPDATE tournament_matches SET game_id = ? WHERE match_id = ?`,
			).bind(gameId, m.match_id),
		);
	}
	if (existingSubmission) {
		// The batch is the atomic unit, so the row it restores carries the
		// verdict this upload was scored to — not the old one for the
		// post-batch link to overwrite (it re-runs the same upsert, and a
		// failure there is logged, not raised).
		const restored =
			challengeContext && challengeVerdict
				? submissionRow(
						challengeContext,
						gameId,
						userId,
						challengeVerdict,
						existingSubmission,
					)
				: existingSubmission;
		allStatements.push(
			env.SHARE_DB.prepare(challengeSubmissionInsert.sql).bind(
				...challengeSubmissionInsert.bindings(restored),
			),
		);
	}
	// Then the screenshots and the reports against them, back verbatim: the
	// same capture-and-reinsert as the submission above, batched for the same
	// reason. Screenshots before reports — a report's FK target is its
	// screenshot row, as the games row above is theirs.
	for (const s of existingScreenshots.screenshots) {
		allStatements.push(
			env.SHARE_DB.prepare(gameScreenshotInsert.sql).bind(
				...gameScreenshotInsert.bindings(s),
			),
		);
	}
	for (const r of existingScreenshots.reports) {
		allStatements.push(
			env.SHARE_DB.prepare(screenshotReportInsert.sql).bind(
				...screenshotReportInsert.bindings(r),
			),
		);
	}
	// The momentum summary, back verbatim for the same reason.
	if (existingMomentumSummary) {
		allStatements.push(
			env.SHARE_DB.prepare(momentumSummaryInsert.sql).bind(
				...momentumSummaryInsert.bindings(existingMomentumSummary),
			),
		);
	}

	try {
		await env.SHARE_DB.batch(allStatements);
	} catch (e) {
		logError("d1_insert_failed", e, {
			game_id: gameId,
			is_reimport: isReimport,
		});
		// On first-upload failure: D1 has nothing pointing at the R2 blobs
		// we just wrote, so delete them to avoid orphans.
		// On re-import failure: D1 still references the R2 blobs (the
		// REPLACE rolled back), but the blob bytes have already been
		// overwritten with the new payload. Deleting them would delete
		// the user's existing game entirely. Leave R2 alone — the old D1
		// row continues to render the new (fresher) data, with a stale
		// parser_version badge. Acceptable degraded state vs. data loss.
		if (!isReimport) {
			const endCleanup = beginR2Op();
			try {
				await Promise.all([
					env.SHARE_BUCKET.delete(blobKey),
					env.SHARE_BUCKET.delete(zipKey),
				]);
			} catch (cleanupErr) {
				logError("orphaned_blob", cleanupErr, { game_id: gameId });
			} finally {
				endCleanup();
			}
		}
		return errorResponse("Database write failed", 500, cors, "D1_FAILED");
	}

	// Auto-link the picked human's OnlineID. Observer uploads (uploaderIndex
	// null) capture nothing — they shouldn't pollute the user's known-id set.
	// A seat carrying an empty id is captureOnlineIds' own guard, so the test
	// here is just the roster column's `string | null` narrowing.
	if (uploaderIndex !== null) {
		const pickedOnlineId = humansByIndex.get(uploaderIndex)?.online_id;
		if (typeof pickedOnlineId === "string") {
			try {
				await captureOnlineIds(env, userId, [pickedOnlineId]);
			} catch (e) {
				// Non-fatal — uploads still succeed even if linking fails.
				logError("capture_online_ids_failed", e, { game_id: gameId });
			}
		}
	}

	// Tournament-linked uploads: move into the user's `Tournament: {name}`
	// collection, force is_public=TRUE, and stamp the match as reported.
	// Failures inside the helper are logged but never reject the upload.
	if (tournamentContext) {
		await linkTournamentMatch(env, gameId, userId, tournamentContext);
	}
	if (challengeContext && challengeVerdict) {
		await linkChallengeSubmission(
			env.SHARE_DB,
			gameId,
			userId,
			challengeContext,
			challengeVerdict,
		);
	}

	// Audit log — distinct event_type for re-imports so admin tooling
	// (./per-ankh admin events --type reimport) can filter cleanly. Both
	// regular types count toward upload rate limits (UPLOAD_EVENT_TYPES);
	// admin_reimport does not (admin sweeps shouldn't trip user caps).
	const auditEventType = adminOverride
		? "admin_reimport"
		: isReimport
			? "reimport"
			: "upload";
	try {
		await env.EVENTS_DB.prepare(
			`INSERT INTO events (event_type, game_id, user_id, ip_address, metadata)
			 VALUES (?, ?, ?, ?, ?)`,
		)
			.bind(
				auditEventType,
				gameId,
				userId,
				ip,
				JSON.stringify({
					blob_size: dataBlob.size,
					decompressed_size: decompressed.byteLength,
					zip_size: rawZip.byteLength,
					uploader_index: uploaderIndex,
					...(challengeContext
						? { challenge_id: challengeContext.challenge_id }
						: {}),
					...(isReimport
						? {
								from_version: existingParserVersion,
								to_version: blob.parser_version,
							}
						: {}),
					...(adminOverride
						? {
								acting_user_id: adminOverride.actingAdminUserId,
								acting_via: adminOverride.actingVia,
							}
						: {}),
				}),
			)
			.run();
	} catch (e) {
		logError("audit_event_log_failed", e, {
			event_type: auditEventType,
			game_id: gameId,
		});
	}

	// Stats cache invalidation — the uploader's bundle shifts. Caught because
	// the game is already stored: a throw here would report a failed upload
	// for a save that landed.
	try {
		await invalidateStatsCache(env, { kind: "user", user_id: userId }, ctx);
	} catch (e) {
		logError("stats_cache_invalidate_failed", e, { game_id: gameId });
	}

	if (isReimport) {
		return jsonResponse(
			{
				game_id: gameId,
				url: `/games/${gameId}`,
				reimported: true,
				from_version: existingParserVersion,
				to_version: blob.parser_version,
			},
			200,
			cors,
		);
	}
	return jsonResponse(
		{
			game_id: gameId,
			url: `/games/${gameId}`,
			...(challengeContext ? { challenge_submitted: true } : {}),
		},
		201,
		cors,
	);
}

// One seat of a save's roster, as the games list serves it under ?players=1.
// Humans and AI both: the Games tab names an AI opponent by its nation, and
// 121 of the 122 AI seats across the 116 saves in test-data/saves/ carry no
// name at all, so dropping them would leave a single-player row with nothing
// opposite the uploader's own nation.
interface GameListPlayer {
	player_index: number;
	player_name: string;
	nation: string | null;
	is_human: boolean;
	// Whether this seat is on the winning team (`player_summaries.is_winner`,
	// set from `winningSeats`). A team game has more than one, so the Games
	// tab names every winning nation from these rather than from
	// `games.winner_nation`, which names one seat (#384).
	is_winner: boolean;
	// The account this seat belongs to, when its online_id names exactly one
	// — the rule the played-games board and the duel extractor already credit
	// seats by. null for an unlinked, ambiguous or absent id (so for every AI
	// seat), and for the uploader's id on a seat they did not claim
	// (onlineIdIsSeatEvidenceSql). ProfileLink renders null as bare text.
	//
	// The id itself stays in the Worker (migration 0044); what crosses the
	// wire is the account it resolves to, which /stats' played board already
	// publishes per public game.
	user_id: string | null;
	slug: string | null;
	// Discord avatar of that account, for the row's player cell — the same
	// pairing (ProfileLink + PlayerAvatar) every tournament surface names a
	// player with. null exactly when user_id is: an unresolved seat has no
	// avatar to show, which is the case PlayerAvatar fills with its
	// unclaimed-slot sprite. discord_id is SELECTed for the CDN address and
	// serialized as no field of its own — but it travels inside the URL, the
	// accepted app-wide shape users.ts spells out (difference 2 there).
	avatar_url: string | null;
}

// The rosters for one page of the games list, keyed by game_id.
//
// Chunked because handleGameList allows limit=500 and D1 caps bound
// parameters at 100 — the same IN-list loader shape the stats aggregates and
// the tournament seat batch use.
async function loadGameListPlayers(
	db: QueryableD1,
	gameIds: string[],
): Promise<Map<string, GameListPlayer[]>> {
	const byGame = new Map<string, GameListPlayer[]>();
	for (const ids of chunk(gameIds, CHUNK_SIZE)) {
		const rows = await db
			.prepare(
				`SELECT ps.game_id, ps.player_index, ps.player_name, ps.nation,
				        ps.is_human, ps.is_winner, uo.user_id, u.slug, u.discord_id,
				        u.avatar_hash
				 FROM player_summaries ps
				 JOIN games g ON g.game_id = ps.game_id
				 LEFT JOIN (${UNAMBIGUOUS_ONLINE_ID_OWNERS_SQL}) uo
				   ON ps.is_human = 1 AND ps.online_id IS NOT NULL
				      AND uo.online_id = ps.online_id
				      AND ${onlineIdIsSeatEvidenceSql("g", "ps", "uo")}
				 LEFT JOIN users u ON u.user_id = uo.user_id
				 WHERE ps.game_id IN (${ids.map(() => "?").join(", ")})
				 ORDER BY ps.game_id, ps.player_index`,
			)
			.bind(...ids)
			.all<{
				game_id: string;
				player_index: number;
				player_name: string;
				nation: string | null;
				is_human: number;
				is_winner: number;
				user_id: string | null;
				slug: string | null;
				discord_id: string | null;
				avatar_hash: string | null;
			}>();
		for (const r of rows.results ?? []) {
			let seats = byGame.get(r.game_id);
			if (!seats) {
				seats = [];
				byGame.set(r.game_id, seats);
			}
			seats.push({
				player_index: r.player_index,
				player_name: r.player_name,
				nation: r.nation,
				is_human: coerceD1Bool(r.is_human) ?? false,
				is_winner: coerceD1Bool(r.is_winner) ?? false,
				user_id: r.user_id,
				slug: r.slug,
				// discord_id comes from the same users row as user_id, so it is
				// non-null whenever the seat resolved (NOT NULL on the column).
				avatar_url: r.discord_id
					? buildAvatarUrl(r.discord_id, r.avatar_hash)
					: null,
			});
		}
	}
	return byGame;
}

export async function handleGameList(
	request: Request,
	env: GamesEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);

	const session = await sessionFromRequest(env, request);
	const url = new URL(request.url);

	// ?user_id selects whose library to list. When omitted, falls back to
	// the session user (preserves legacy callers like the no-arg
	// listGames() from /account). When present and ≠ session user, the
	// viewer is a visitor or anon — restrict to is_public=1.
	const targetParam = url.searchParams.get("user_id");
	let targetUserId: string;
	let viewerOwnsTarget: boolean;
	if (targetParam !== null) {
		if (!/^[A-Za-z0-9_-]{21}$/.test(targetParam)) {
			return errorResponse("Invalid user_id", 400, cors, "INVALID_USER_ID");
		}
		targetUserId = targetParam;
		viewerOwnsTarget = session?.data.user_id === targetUserId;
	} else {
		if (!session) {
			return errorResponse("Unauthorized", 401, cors, "UNAUTHORIZED");
		}
		targetUserId = session.data.user_id;
		viewerOwnsTarget = true;
	}

	// Number.isFinite (not || / ??) so an explicit limit=0 isn't silently
	// bumped to 50 — parseInt yields NaN on bad input, and `0 || 50` is 50.
	const limitRaw = parseInt(url.searchParams.get("limit") ?? "50", 10);
	const limit = Math.min(Number.isFinite(limitRaw) ? limitRaw : 50, 500);
	const offsetRaw = parseInt(url.searchParams.get("offset") ?? "0", 10);
	const offset = Math.max(Number.isFinite(offsetRaw) ? offsetRaw : 0, 0);

	// Scope: the single selection the home-page scope row drives (and that
	// resolveUserCorpus applies to the stats bundle), so the table and the
	// aggregates agree on the in-scope set. Identity visibility (visitor →
	// is_public=1) is folded into the shared predicate via viewerOwnsTarget.
	const scopeSelection = parseScopeParam(url.searchParams.get("scope"));

	// Server-side search + structured chips. All optional; combine with
	// AND so the Games-tab free-text search composes with the nation /
	// result / date chips. Empty strings are treated as absent.
	const { q, nation, sort } = parseGameListQuery(url.searchParams);
	const dateRaw = url.searchParams.get("date");
	const date = dateRaw && /^\d{4}-\d{2}-\d{2}$/.test(dateRaw) ? dateRaw : null;
	const resultRaw = url.searchParams.get("result");
	const result = resultRaw === "win" || resultRaw === "loss" ? resultRaw : null;

	// Roster opt-in, for the Games tab's player cell. One extra query per
	// page, so a caller that doesn't name opponents, such as /account's
	// 500-row maintenance list, doesn't ask and doesn't pay for it.
	const wantPlayers = url.searchParams.get("players") === "1";

	const scope = buildUserScopeWhere({
		scope: scopeSelection,
		viewerOwnsTarget,
	});
	let where = `user_id = ?${scope.clause}`;
	const bindings: (string | number)[] = [targetUserId, ...scope.binds];
	if (q !== null) {
		// LIKE matches `%` (any run) and `_` (one char); escape user input so a
		// search for "100%" doesn't match everything. ESCAPE '\\' opts the
		// pattern into backslash-escaping. LOWER both sides for
		// case-insensitive substring match without depending on D1 collation.
		const likePattern = `%${escapeLikeValue(q).toLowerCase()}%`;
		// Match the game title (game_name / owner rename) and the uploader's
		// nation. Searching by nation is the common case when a save was never
		// given a custom name.
		const nationMatch = nationSearchSql("user_nation", q);
		where += ` AND (LOWER(game_name) LIKE ? ESCAPE '\\' OR LOWER(display_name) LIKE ? ESCAPE '\\' OR ${nationMatch.sql})`;
		bindings.push(likePattern, likePattern, ...nationMatch.binds);
	}
	if (nation !== null) {
		// Filter on the raw user_nation column (not the COALESCE'd fallback)
		// so chip clicks line up with the stats chart's buckets, which group
		// on `user_nation IS NOT NULL` (cloud/src/stats.ts).
		where += " AND user_nation = ?";
		bindings.push(nation);
	}
	if (date !== null) {
		where += " AND substr(save_date, 1, 10) = ?";
		bindings.push(date);
	}
	if (result !== null) {
		// Win/loss chip. Observer-mode uploads (user_won NULL) match
		// neither and are excluded from both buckets.
		where += " AND user_won = ?";
		bindings.push(result === "win" ? 1 : 0);
	}

	// Sort. Default save_date DESC so the Games-tab month-grouped rendering
	// produces contiguous month buckets (month dividers are only shown for
	// date sorts). created_at is the deterministic tiebreak in every mode.
	// gameNationSql: when the uploader didn't pick a nation
	// (observer-mode uploads, older rows pre-dating user_nation capture),
	// fall back to the first human player's nation so formatGameTitle
	// produces the same "{Nation} - {N} turns" string as the game-detail
	// header — handleGameDetail reads the same helper.
	const orderBy = gameListOrderSql(sort);
	const rows = await env.SHARE_DB.prepare(
		`SELECT game_id, game_name, display_name, save_date, total_turns,
		        ${gameNationSql("games")} AS user_nation,
		        ${uploaderPlayerIndexSql("games")} AS uploader_player_index,
		        user_won, winner_nation, victory_type,
		        map_size, map_class, is_public, collection_id, created_at,
		        parser_version
		 FROM games WHERE ${where}
		 ORDER BY ${orderBy}
		 LIMIT ? OFFSET ?`,
	)
		.bind(...bindings, limit, offset)
		.all();
	const total = await env.SHARE_DB.prepare(
		`SELECT COUNT(*) AS count FROM games WHERE ${where}`,
	)
		.bind(...bindings)
		.first<{ count: number }>();

	const games = (rows.results ?? []).map((r) =>
		normalizeGameListRow(r as Record<string, unknown>),
	);
	if (wantPlayers && games.length > 0) {
		const byGame = await loadGameListPlayers(
			env.SHARE_DB,
			games.map((g) => g.game_id as string),
		);
		for (const g of games) {
			g.players = byGame.get(g.game_id as string) ?? [];
		}
	}
	return jsonResponse({ games, total: total?.count ?? 0 }, 200, cors);
}

// ---------- Public game cards ----------

// The game-row columns the public card shape is assembled from — the contract
// between publicGameCardSelectSql below and assemblePublicGameCards.
export interface PublicGameCardRow {
	game_id: string;
	game_name: string | null;
	display_name: string | null;
	user_nation: string | null;
	user_won: number | null;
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
	// Prefixed like the other uploader columns: a game row is one of the
	// flattened shapes Decision 1 (#186) names, so a bare `slug` here would
	// read as the game's own.
	uploader_slug: string | null;
	uploader_discord_id: string;
	uploader_avatar_hash: string | null;
}

// The tables behind every PublicGameCardRow. A list that counts its matches
// reads the same ones, so its total counts the rows its pages show.
export const PUBLIC_GAME_CARD_FROM_SQL = `FROM games g
		 JOIN users u ON g.user_id = u.user_id`;

// The SELECT list and joins behind every PublicGameCardRow, shared by every
// query that produces one. Those queries differ in their WHERE/ORDER BY/LIMIT
// and in nothing else, which is exactly the shape that drifts when it is
// written twice: a column added for one card surface has to reach the others,
// since they all feed the same assembly.
//
// gameNationSql supplies a usable nation for observer-mode
// uploads, so a card's player crest matches the game-detail header — see
// listGames.
//
// `extraColumns` is appended to the list for a caller that needs more than the
// card shape: the OG card also reads `g.updated_at`, to decide whether the URL
// it was asked for is the canonical one. The feed has no use for it and does
// not return it.
export function publicGameCardSelectSql(
	extraColumns: readonly string[] = [],
): string {
	const extra = extraColumns.map((c) => `,\n\t\t        ${c}`).join("");
	return `SELECT g.game_id, g.game_name, g.display_name,
		        ${gameNationSql("g")} AS user_nation,
		        g.user_won,
		        g.winner_nation, g.winner_name, g.victory_type,
		        g.map_size, g.map_class, g.difficulty, g.total_turns,
		        g.save_date, g.created_at,
		        g.user_id AS uploader_user_id,
		        ${displayNameSql("u")} AS uploader_display_name,
		        u.slug AS uploader_slug,
		        u.discord_id AS uploader_discord_id,
		        u.avatar_hash AS uploader_avatar_hash${extra}
		 ${PUBLIC_GAME_CARD_FROM_SQL}`;
}

export interface PublicGameCardPlayer {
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
	momentum_series: Array<{ turn: number; p: number }>;
}

export type PublicGameCard = Omit<
	PublicGameCardRow,
	"user_won" | "uploader_discord_id" | "uploader_avatar_hash"
> & {
	user_won: boolean | null;
	uploader_avatar_url: string;
	players: PublicGameCardPlayer[];
};

// Everything the home feed's card shape needs beyond the game row itself: the
// player roster and the two per-turn series, indexed and attached.
//
// Shared by every surface that renders the card, since they all render it
// from the same fields. Only the game-row query differs between them, and it
// differs in ways that can't be folded into one: the feed, for example, drops
// challenge runs and takes the newest twenty, while the OG card is one game by
// id and must serve a challenge run's own page. Everything downstream of the
// rows is the same for any number of rows, so it lives here once.
//
// `games` must be non-empty — the fan-outs build an `IN (…)` from it. Each
// caller checks before it gets here.
export async function assemblePublicGameCards(
	db: QueryableD1,
	games: readonly PublicGameCardRow[],
): Promise<PublicGameCard[]> {
	const gameIds = games.map((g) => g.game_id);
	const placeholders = gameIds.map(() => "?").join(", ");

	// The two fan-outs go out together: both bind only `gameIds` and neither
	// reads the other, so awaiting them in sequence paid a second crossing to
	// ENAM for nothing. Three blocking round trips rather than four — the
	// game list above still has to land first, since it is what supplies
	// `gameIds`.
	const [playerRows, seriesRows] = await Promise.all([
		// Player summaries for every game in the list — humans AND AI. The
		// sparkline renders every nation; AI lines fill in the picture of how
		// the game played out, not just the human seats.
		//
		// cities_total / techs_completed / laws_count + is_winner power the
		// home's Nations-card-style featured-player block, mirroring the
		// Overview tab's per-player card.
		db
			.prepare(
				`SELECT game_id, player_index, player_name, nation, is_human, is_uploader,
			        is_winner, final_points, cities_total, techs_completed, laws_count
			 FROM player_summaries
			 WHERE game_id IN (${placeholders})
			 ORDER BY game_id, player_index`,
			)
			.bind(...gameIds)
			.all<{
				game_id: string;
				player_index: number;
				player_name: string;
				nation: string | null;
				is_human: number;
				is_uploader: number;
				is_winner: number;
				final_points: number | null;
				cities_total: number | null;
				techs_completed: number | null;
				laws_count: number | null;
			}>(),
		// Per-turn victory points for every player — humans and AI.
		db
			.prepare(
				`SELECT game_id, player_index, turn, points, momentum
			 FROM game_player_turn
			 WHERE game_id IN (${placeholders})
			 ORDER BY game_id, player_index, turn`,
			)
			.bind(...gameIds)
			.all<{
				game_id: string;
				player_index: number;
				turn: number;
				points: number | null;
				momentum: number | null;
			}>(),
	]);

	// Index series rows by (game_id, player_index) so the assembly loop
	// stays O(N) instead of N² scans. Skip NULL points: games uploaded
	// before the points ingest (and not yet reindexed via /admin/reindex)
	// have rows with NULL points — emitting them would draw a flat-zero
	// line. Dropping them leaves vp_series empty so gameSparklineOption's
	// guard hides the chart until the game is backfilled.
	const seriesByPlayer = new Map<string, Array<{ turn: number; vp: number }>>();
	// Momentum rides the same rows; NULL everywhere for FFA / not-yet-reindexed
	// games, which leaves the card on its VP fallback.
	const momentumByPlayer = new Map<
		string,
		Array<{ turn: number; p: number }>
	>();
	for (const r of seriesRows.results ?? []) {
		const key = `${r.game_id}:${r.player_index}`;
		if (r.points !== null) {
			let arr = seriesByPlayer.get(key);
			if (!arr) {
				arr = [];
				seriesByPlayer.set(key, arr);
			}
			arr.push({ turn: r.turn, vp: r.points });
		}
		if (r.momentum !== null) {
			let arr = momentumByPlayer.get(key);
			if (!arr) {
				arr = [];
				momentumByPlayer.set(key, arr);
			}
			arr.push({ turn: r.turn, p: r.momentum });
		}
	}

	const playersByGame = new Map<string, PublicGameCardPlayer[]>();
	for (const r of playerRows.results ?? []) {
		let arr = playersByGame.get(r.game_id);
		if (!arr) {
			arr = [];
			playersByGame.set(r.game_id, arr);
		}
		arr.push({
			player_index: r.player_index,
			player_name: r.player_name,
			nation: r.nation,
			is_human: r.is_human === 1,
			is_uploader: r.is_uploader === 1,
			is_winner: r.is_winner === 1,
			final_points: r.final_points,
			cities_total: r.cities_total,
			techs_completed: r.techs_completed,
			laws_count: r.laws_count,
			vp_series: seriesByPlayer.get(`${r.game_id}:${r.player_index}`) ?? [],
			momentum_series:
				momentumByPlayer.get(`${r.game_id}:${r.player_index}`) ?? [],
		});
	}

	return games.map((g) => ({
		game_id: g.game_id,
		game_name: g.game_name,
		display_name: g.display_name,
		user_nation: g.user_nation,
		user_won: coerceD1Bool(g.user_won),
		winner_nation: g.winner_nation,
		winner_name: g.winner_name,
		victory_type: g.victory_type,
		map_size: g.map_size,
		map_class: g.map_class,
		difficulty: g.difficulty,
		total_turns: g.total_turns,
		save_date: g.save_date,
		created_at: g.created_at,
		uploader_user_id: g.uploader_user_id,
		uploader_display_name: g.uploader_display_name,
		uploader_slug: g.uploader_slug,
		uploader_avatar_url: buildAvatarUrl(
			g.uploader_discord_id,
			g.uploader_avatar_hash,
		),
		players: playersByGame.get(g.game_id) ?? [],
	}));
}

// GET /v1/games/public-recent — anonymous, IP-rate-limited list of the most
// recent is_public=1 games across all users. Used to populate the marketing
// home page (src/routes/+page.svelte) with a discovery feed. Each row carries
// the full player roster (humans + AI) and their per-turn victory-points
// series so the home cards can render an in-place VP sparkline without N
// follow-up fetches.
//
// Challenge runs are out of the feed, on the same predicate the /stats slices,
// the played-games board and the profile header read (noChallengeRunsSql). An
// accepted run is forced public on upload (assignToNamedCollection), so a busy
// board would otherwise be the newest public games there are — and every one
// of them is the same fixed map played to the same rule set, which is what the
// challenge page itself shows.
//
// PII stance mirrors anonymous /v1/games/:id: only display_name (already
// public on /games/[id] pages) and player_name (the in-game character) are
// returned. No online_ids, no email.
export async function handlePublicRecentGames(
	request: Request,
	env: GamesEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);

	// Rate limit: share the anon_read bucket — same logical category as the
	// public game-detail read.
	const limited = await enforceReadRateLimit(
		env,
		request,
		cors,
		ANON_READ_BUDGET,
		ANON_READS_PER_HOUR,
	);
	if (limited) return limited;

	const PUBLIC_RECENT_LIMIT = 20;

	// Latest public games + uploader display name. Columns and joins from
	// publicGameCardSelectSql, shared with the per-game OG card; what is left
	// here is the only thing that differs — the feed drops challenge runs,
	// which are forced public on upload, and takes the newest twenty.
	const gameRows = await env.SHARE_DB.prepare(
		`${publicGameCardSelectSql()}
		 WHERE g.is_public = 1
		   AND ${noChallengeRunsSql("g")}
		 ORDER BY g.save_date DESC NULLS LAST, g.created_at DESC
		 LIMIT ?`,
	)
		.bind(PUBLIC_RECENT_LIMIT)
		.all<PublicGameCardRow>();

	const games = gameRows.results ?? [];
	if (games.length === 0) {
		return jsonResponse({ games: [] }, 200, cors);
	}

	const responseGames = await assemblePublicGameCards(env.SHARE_DB, games);

	// Public cache: 60s edge, 5min browser. Short TTL keeps newly uploaded
	// public games surfacing on the home page within a minute.
	return new Response(JSON.stringify({ games: responseGames }), {
		status: 200,
		headers: {
			"Content-Type": "application/json",
			"Cache-Control": "public, max-age=300, s-maxage=60",
			...cors,
			Vary: "Origin",
		},
	});
}

export async function handleGameDetail(
	gameId: string,
	request: Request,
	env: GamesEnv,
	// Carries the blob-cache fill on waitUntil so it stays off the response
	// path — same reason the video cache takes it.
	ctx: ExecutionContext,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);

	const session = await sessionFromRequest(env, request);

	// Anonymous public reads pay a per-IP rate-limit count (the gate below).
	// A sessionless request cannot be the owner, so for those the count is
	// issued here, alongside the games-row read, instead of after it: the two
	// are independent, and running them in sequence charged the anonymous
	// read two blocking cross-region round trips where one wave suffices.
	// This is exact rather than speculative — non-ownership is already certain
	// before either query. Signed-in requests keep the sequential path: they
	// may be the owner, and owners aren't counted at all, so issuing the
	// query for them would be waste. Scrapers are exempt from the gate, so
	// they're exempt from the read too.
	const ip = getClientIp(request) ?? "untrusted";
	const ua = request.headers.get("User-Agent");
	const anonReadCount =
		session === null && !isScraperUA(ua)
			? countEventsSince(env.EVENTS_DB, "anon_read", "ip_address", ip)
			: null;
	// The 404/401/403 returns below discard this result, so attach a handler
	// now to keep a D1 failure on those paths from surfacing as an unhandled
	// rejection. The awaits at the gate still see the original promise and
	// still throw — a failed count must 500 rather than fail the limiter open.
	anonReadCount?.catch(() => {});

	// gameNationSql: see listGames for the rationale — same
	// fallback so the H1 title and sidebar agree on a save's nation when the
	// uploader didn't pick one. The header also drops its client-side
	// players-array fallback now that this query supplies a usable value.
	const row = await env.SHARE_DB.prepare(
		`SELECT g.user_id, g.is_public, g.display_name, g.user_won,
		        g.parser_version, g.updated_at,
		        g.user_nation AS uploader_nation,
		        ${uploaderPlayerIndexSql("g")} AS uploader_player_index,
		        ${gameNationSql("g")} AS user_nation,
		        ${displayNameSql("u")} AS user_display_name,
		        u.slug AS user_slug,
		        u.discord_id AS user_discord_id,
		        u.avatar_hash AS user_avatar_hash,
		        ${SUMMARY_COLUMNS_SQL}
		 FROM games g
		 JOIN users u ON g.user_id = u.user_id
		 ${SUMMARY_JOIN_SQL}
		 WHERE g.game_id = ?`,
	)
		.bind(gameId)
		// The momentum summary's columns ride on this read rather than a
		// query of their own, so serving it adds no round trip.
		.first<
			{
				user_id: string;
				is_public: number;
				display_name: string | null;
				// Part of the blob cache key — see cacheKey in blob-cache.ts.
				parser_version: string;
				// Bumped by every writer of this game's ROW, the admin reindex
				// included — not by a change to another table the card reads.
				// Returned below so the page can version its og:image URL — see
				// buildMeta in src/routes/games/[id]/+layout.ts.
				updated_at: string;
				user_nation: string | null;
				// Raw uploader choice (un-COALESCE'd); null = observer upload.
				// Distinct from user_nation above, which falls back to the first
				// human for display. Read by the map view to pick the player the
				// chrome opens on, NOT by the reparse — that round-trips
				// uploader_player_index below, which a mirror matchup can't blur.
				uploader_nation: string | null;
				// The claimed seat's player_index, from the is_uploader flag the
				// summaries carry. Null on an observer upload — the nation above
				// is null for the same reason, but matching a nation back to a
				// seat can't tell two humans on the same nation apart, so the
				// index is what a client editing the pick checks against.
				uploader_player_index: number | null;
				user_won: number | null;
				user_display_name: string;
				// Prefixed: these fields are spread onto the blob, which already
				// carries the game's own identity (see the transform below).
				user_slug: string | null;
				// Not served: the transform builds user_avatar_url from them.
				user_discord_id: string;
				user_avatar_hash: string | null;
			} & SummaryColumns
		>();
	if (!row) return errorResponse("Not found", 404, cors, "NOT_FOUND");

	const isOwner = session?.data.user_id === row.user_id;
	const isPublic = row.is_public === 1;

	if (!isOwner && !isPublic) {
		// Anonymous → 401 so the frontend can show the sign-in card.
		// Signed-in non-owner → 403 (the game exists but isn't theirs).
		return session
			? errorResponse("Forbidden", 403, cors, "FORBIDDEN")
			: errorResponse("Unauthorized", 401, cors, "UNAUTHORIZED");
	}

	// Anonymous public reads: rate-limit per IP via the D1 `events` table
	// (global, not per-POP), exempting known link-preview scrapers
	// (Discord/Slack/Twitter/etc.). Untrusted IP (CF-RAY missing) → shared
	// "untrusted" bucket so per-IP enforcement doesn't silently degrade in
	// a misconfigured topology.
	//
	// Gate order is unchanged — 404, then 401/403, then 429, then the audit
	// insert — so hoisting the count above the row read shifts no decision.
	if (!isOwner && !isScraperUA(ua)) {
		// Sessionless requests reuse the count already in flight; signed-in
		// non-owners issue it here, now that ownership is known.
		const count = await (anonReadCount ??
			countEventsSince(env.EVENTS_DB, "anon_read", "ip_address", ip));
		if (count >= ANON_READS_PER_HOUR) {
			return errorResponse(
				ANON_READ_BUDGET.message,
				429,
				cors,
				ANON_READ_BUDGET.code,
			);
		}
		// Audit-log fire-and-forget — same pattern as the download path.
		// A logging hiccup mustn't 500 a public-game view.
		env.EVENTS_DB.prepare(
			`INSERT INTO events (event_type, game_id, ip_address)
			 VALUES ('anon_read', ?, ?)`,
		)
			.bind(gameId, ip)
			.run()
			.catch((e: unknown) => {
				logError("audit_event_log_failed", e, {
					event_type: "anon_read",
					game_id: gameId,
				});
			});
	}

	// Non-owner reads go through the per-POP blob cache (see blob-cache.ts):
	// they're the repeat traffic, and they're the ones paying a full ENAM
	// round trip on every view. Owners read R2 directly — their response is
	// `private, no-store` so a reload right after a reparse must show the new
	// bytes, which a cache entry filled in another POP would break.
	const blobKey = `games/${gameId}.json.gz`;
	const compressed = isOwner
		? await readBlob(env.SHARE_BUCKET, blobKey, "bypass")
		: await getBlobCached(env.SHARE_BUCKET, blobKey, row.parser_version, ctx);
	if (!compressed) {
		return errorResponse("Blob missing", 404, cors, "BLOB_MISSING");
	}

	// Decompress in Worker — Cloudflare strips Content-Encoding from Worker
	// responses, so we can't pass the compressed body through directly.
	const decompressed = await decompressWithLimit(
		compressed,
		MAX_BLOB_DECOMPRESSED,
	);

	// Parse, transform, re-serialize. Owner gets an `is_public` flag
	// injected for the visibility toggle's initial state; anonymous viewers
	// get the blob with online_id stripped (PII protection — see
	// stripOnlineIds). Everyone gets the uploader's identity
	// (user_id, user_nation, user_won, user_display_name) so the detail view
	// can surface "becked won as Tamil" even when the save's winner_name is
	// the empty string (Old World writes "" for solo games where the
	// player didn't customize their leader name), and show the uploader's
	// avatar and name, linked to their profile, under the game's title
	// (user_avatar_url, user_slug). display_name and the avatar URL are the
	// same public identity /v1/games/public-recent already returns; user_id is the
	// opaque profile-URL nanoid (the /users/:id path segment), not a real
	// name — no meaningful new PII. FullGameData is a looseObject schema so
	// the extra top-level fields are non-breaking.
	const parsed = JSON.parse(new TextDecoder().decode(decompressed)) as unknown;
	const momentumSummary = storedSummary(row);
	// With no summary stored, a signed-in view of a two-human game starts an
	// attempt after the response is built, from the blob already in hand. A
	// view served from the shared cache never reaches here and starts nothing;
	// the owner's response is never stored and a signed-in non-owner's fills a
	// per-cookie entry, so both reach it.
	//
	// The response cannot carry the attempt's result. It carries
	// `momentum_summary_pending` instead, and game detail's momentum chart
	// (GameMomentum.svelte) asks GET /v1/games/:id/momentum-summary for the
	// result. The attempt can still refuse after the response is sent: the off
	// switch, a curve too short to score, the claim and the AI ledger are all
	// checked inside it. So the flag says only that an attempt may be running.
	const roster = (parsed as { player_roster?: { is_human?: boolean }[] })
		.player_roster;
	const summaryPending =
		session != null &&
		summaryMayBeAttempted(row) &&
		twoHumanSeats(roster ?? []) != null;
	const baseBlob = isOwner
		? { ...(parsed as Record<string, unknown>), is_public: isPublic }
		: (stripOnlineIds(parsed) as Record<string, unknown>);
	const transformed = {
		...baseBlob,
		user_id: row.user_id,
		user_nation: row.user_nation,
		// Raw uploader nation (null = observer) — the map view keys its
		// opening player on it. The index beside it is what the owner's
		// player picker checks (see GameActions) and what a reparse from the
		// detail page round-trips (see ReparseButton); a nation can't do the
		// latter two, because it names two seats in a mirror matchup.
		uploader_nation: row.uploader_nation,
		uploader_player_index: row.uploader_player_index,
		user_won: coerceD1Bool(row.user_won),
		user_display_name: row.user_display_name,
		user_slug: row.user_slug,
		user_avatar_url: buildAvatarUrl(row.user_discord_id, row.user_avatar_hash),
		display_name: row.display_name,
		// The link-preview card's cache-busting version. Served to owner and
		// non-owner alike: the <head> is rendered the same for both, and the
		// card itself is public.
		updated_at: row.updated_at,
		// The momentum panel's written summary, to everyone who can view the
		// game, once one is stored (issue #406). Absent until then.
		...(momentumSummary ? { momentum_summary: momentumSummary } : {}),
		...(summaryPending ? { momentum_summary_pending: true } : {}),
	};
	const bodyText = JSON.stringify(transformed);

	if (session && summaryPending) {
		ctx.waitUntil(
			generateMomentumSummary(
				env,
				{ gameId, parserVersion: row.parser_version, blob: parsed },
				session.data.user_id,
			),
		);
	}

	// Vary: Cookie keeps the shared-cache key correct, and Workers Cache
	// honors it with no allowlist (`[cache]`, cloud/wrangler.toml). Scrapers
	// and signed-out visitors send no Cookie header → one key, which can only
	// ever hold the stripOnlineIds body below. An owner's request carries a
	// different Cookie string *and* takes the `private, no-store` branch, so
	// their blob is never stored at all.
	//
	// A cookie-bearing non-owner does not bypass that cache — it gets a
	// per-cookie entry. Cookie values are compared verbatim, with no
	// normalization, so every distinct string is its own stored variant. Two
	// consequences, neither a hole: the "served in the visitor's own colo,
	// crosses nothing" win reaches signed-out viewers and scrapers rather than
	// signed-in ones, whose variant is theirs alone; and any Cloudflare-managed
	// cookie a visitor picks up forks another entry. Origin must also be in
	// Vary so the credentialed-CORS response isn't reused for a different
	// origin — combine both rather than letting `...cors` clobber Cookie.
	return new Response(bodyText, {
		status: 200,
		headers: {
			"Content-Type": "application/json",
			// Owners get no-store so post-mutation reloads (reparse,
			// visibility toggle) always see fresh data. Public viewers
			// cache 1h in the browser (max-age) but only 60s at the edge
			// (s-maxage) — short edge TTL means a Make Private toggle
			// propagates within ~1min instead of hanging on the CDN for
			// an hour.
			"Cache-Control": isOwner
				? "private, no-store"
				: "public, max-age=3600, s-maxage=60",
			...cors,
			Vary: "Cookie, Origin",
		},
	});
}

// CSRF stance for PATCH/DELETE on /v1/games/:id and DELETE on /v1/games/:id:
// session cookies are SameSite=Lax + Secure. PATCH/DELETE are non-simple
// methods, so a cross-site fetch hits a CORS preflight and is blocked by the
// ALLOWED_ORIGINS allowlist; HTML forms can't emit PATCH/DELETE at all. No
// CSRF token is needed under that stance — if we ever loosen CORS or accept
// POST mutations, revisit and add an `X-CSRF-Token` requirement.
//
// PATCH /v1/games/:id — owner-only mutation of four optional fields:
//   { is_public?: boolean, collection_id?: number | null,
//     display_name?: string | null, uploader_player_index?: number | null }
// At least one must be present. is_public toggles share visibility and is
// rate-limited 60/hr/user via the 'visibility_change' audit event.
// collection_id moves the game between collections owned by the same user;
// not rate-limited (routine UX), audited as 'collection_change'.
// display_name sets the owner-editable title; null clears it, letting the
// client fall back to the save's own game_name and then the nation/turns
// derivation. Not rate-limited, audited as 'name_change'.
// uploader_player_index corrects which player the owner was — the pick made
// at upload time, which decides games.user_nation / user_won and the
// player_summaries.is_uploader flag the duel ratings attribute by. Refused
// on a tournament-linked save (UPLOADER_LOCKED_TOURNAMENT) and on a run on
// an open challenge (LINKED_TO_OPEN_CHALLENGE), rate-limited 20/hr/user,
// audited as 'uploader_change'. Ratings follow on the next cron rebuild; no
// reparse is involved, since the roster is already in the blob.
export async function handleGamePatch(
	gameId: string,
	request: Request,
	env: GamesEnv,
	ctx: ExecutionContext,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);

	const session = await sessionFromRequest(env, request);
	if (!session) return errorResponse("Unauthorized", 401, cors, "UNAUTHORIZED");
	const userId = session.data.user_id;

	const row = await env.SHARE_DB.prepare(
		"SELECT user_id FROM games WHERE game_id = ?",
	)
		.bind(gameId)
		.first<{ user_id: string }>();
	// Don't leak existence: 404 covers both "no game" and "not yours".
	if (!row || row.user_id !== userId) {
		return errorResponse("Not found", 404, cors, "NOT_FOUND");
	}

	let parsed: unknown;
	try {
		parsed = await request.json();
	} catch {
		return errorResponse("Invalid JSON body", 400, cors, "INVALID_JSON");
	}
	const validation = v.safeParse(GamePatchSchema, parsed);
	if (!validation.success) {
		return errorResponse(
			`Invalid body: ${validation.issues[0]?.message ?? "unknown"}`,
			400,
			cors,
			"INVALID_BODY",
		);
	}
	const { is_public, collection_id, display_name, uploader_player_index } =
		validation.output;

	// Rate-limit only when is_public is being changed. A pure collection
	// move shouldn't burn the user's hourly toggle budget.
	if (is_public !== undefined) {
		if (
			(await countEventsSince(
				env.EVENTS_DB,
				"visibility_change",
				"user_id",
				userId,
			)) >= PER_USER_PATCH_PER_HOUR
		) {
			return errorResponse(
				"Per-user toggle limit exceeded",
				429,
				cors,
				"RATE_LIMIT_USER",
			);
		}
	}

	// Tournament lockout: a game linked to a match in an active tournament
	// stays public so anonymous viewers can see the linked save on the
	// tournament page. The owner can still flip it private once the
	// tournament reaches 'complete' status.
	if (is_public === false) {
		const link = await env.SHARE_DB.prepare(
			`SELECT 1 FROM tournament_matches m
			 JOIN tournament_rounds r ON r.round_id = m.round_id
			 JOIN tournaments t ON t.tournament_id = r.tournament_id
			 WHERE m.game_id = ? AND t.status != 'complete'
			 LIMIT 1`,
		)
			.bind(gameId)
			.first();
		if (link) {
			return errorResponse(
				"Game is linked to an active tournament match",
				409,
				cors,
				"LINKED_TO_ACTIVE_TOURNAMENT",
			);
		}
		// Same for a run on an open challenge: the leaderboard links to it.
		if (await isRunOnOpenChallenge(env.SHARE_DB, gameId)) {
			return openChallengeRunResponse(cors);
		}
		// And a game with screenshots stays public. Every screenshot object is
		// served from a public, edge-cached host with no per-request gate
		// (cloud/src/screenshots/), so a private game with screenshots would
		// be a game whose images carry on being public anyway — the invariant
		// has to hold here or it holds nowhere. Removing the screenshots is
		// the way to make such a game private.
		//
		// OBJECT_STORED_WHERE is the filter the storage caps use, and it is
		// the same question here: a taken-down row's object was deleted, so it
		// has nothing left to keep public and nothing to pin, while a
		// classifier-queued row DOES pin the game, because its object is
		// public — unlinked but ungated. Which is why the galleries send such
		// a row to its uploader: this refusal has to name a remedy they can
		// reach.
		const screenshots = await env.SHARE_DB.prepare(
			`SELECT COUNT(*) AS count FROM game_screenshots
			 WHERE game_id = ? AND ${OBJECT_STORED_WHERE}`,
		)
			.bind(gameId)
			.first<{ count: number }>();
		if ((screenshots?.count ?? 0) > 0) {
			return errorResponse(
				"Remove this game's screenshots before making it private",
				409,
				cors,
				"HAS_SCREENSHOTS",
			);
		}
	}

	// Ownership check on collection_id: prevent moving a game into another
	// user's collection. 404 (not 403) so we don't reveal which IDs exist.
	if (collection_id !== undefined && collection_id !== null) {
		const owns = await env.SHARE_DB.prepare(
			"SELECT 1 FROM collections WHERE collection_id = ? AND user_id = ?",
		)
			.bind(collection_id, userId)
			.first<{ 1: number }>();
		if (!owns) {
			return errorResponse("Not found", 404, cors, "NOT_FOUND");
		}
	}

	// uploader_player_index: everything that can refuse the correction runs
	// here, with the handler's other guards, so a rejected pick can't land
	// after an is_public or display_name change already wrote in the same
	// request. The pick itself is checked against the stored blob's roster —
	// the gate handleGameUpload applies to the form field of the same name.
	let uploaderChange:
		| {
				index: number | null;
				userNation: string | null;
				userWon: boolean | null;
				onlineId: string | null;
		  }
		| undefined;
	if (uploader_player_index !== undefined) {
		if (
			(await countEventsSince(
				env.EVENTS_DB,
				"uploader_change",
				"user_id",
				userId,
			)) >= PER_USER_UPLOADER_CHANGE_PER_HOUR
		) {
			return errorResponse(
				"Per-user player-change limit exceeded",
				429,
				cors,
				"RATE_LIMIT_USER",
			);
		}

		// Tournament lock, same as the re-import path: the match's slot
		// mapping records which player the uploader was, and stays the
		// historical record once the match is reported — so this is refused
		// for every linked save, not only one in an active tournament.
		const linked = await env.SHARE_DB.prepare(
			"SELECT 1 FROM tournament_matches WHERE game_id = ? LIMIT 1",
		)
			.bind(gameId)
			.first();
		if (linked) {
			return errorResponse(
				"Cannot change your player on a save linked to a tournament match",
				409,
				cors,
				"UPLOADER_LOCKED_TOURNAMENT",
			);
		}

		// Same for a run on an open challenge, the guard going private and
		// deleting already share: the upload path requires a run's uploader to
		// BE the map's seat (CHALLENGE_WRONG_SEAT above), and the verdict is
		// scored once and persisted, never rescored — so moving the seat would
		// leave a live leaderboard row attributed to a player the uploader no
		// longer claims.
		if (await isRunOnOpenChallenge(env.SHARE_DB, gameId)) {
			return openChallengeRunResponse(cors);
		}

		// Uncached read, like the owner branch of the detail endpoint: the
		// roster this validates against has to be the bytes R2 holds now.
		const blob = await readGameBlobUncached(env.SHARE_BUCKET, gameId);
		if (!blob) {
			return errorResponse("Blob missing", 404, cors, "BLOB_MISSING");
		}
		const roster = blob.player_roster as PlayerRosterEntry[];
		const picked =
			uploader_player_index === null
				? null
				: roster.find(
						(p) => p.is_human && p.player_index === uploader_player_index,
					);
		if (uploader_player_index !== null && !picked) {
			return errorResponse(
				`Player index ${uploader_player_index} not found among humans`,
				400,
				cors,
				"UNKNOWN_PLAYER_INDEX",
			);
		}
		const { userNation, userWon } = deriveUploaderColumns(
			roster,
			blob.match_metadata.winner,
			uploader_player_index,
		);
		uploaderChange = {
			index: uploader_player_index,
			userNation,
			userWon,
			onlineId: picked?.online_id ?? null,
		};
	}

	const ip = request.headers.get("CF-Connecting-IP");

	if (is_public !== undefined) {
		await env.SHARE_DB.prepare(
			"UPDATE games SET is_public = ?, updated_at = datetime('now') WHERE game_id = ?",
		)
			.bind(is_public ? 1 : 0, gameId)
			.run();
		// A private game has no map picture, so the stored one goes.
		if (!is_public) await removeMapPicture(env, gameId);
		try {
			await env.EVENTS_DB.prepare(
				`INSERT INTO events (event_type, game_id, user_id, ip_address, metadata)
				 VALUES ('visibility_change', ?, ?, ?, ?)`,
			)
				.bind(gameId, userId, ip, JSON.stringify({ is_public }))
				.run();
		} catch (e) {
			logError("audit_event_log_failed", e, {
				event_type: "visibility_change",
				game_id: gameId,
			});
		}
	}

	if (collection_id !== undefined) {
		await env.SHARE_DB.prepare(
			"UPDATE games SET collection_id = ?, updated_at = datetime('now') WHERE game_id = ?",
		)
			.bind(collection_id, gameId)
			.run();
		try {
			await env.EVENTS_DB.prepare(
				`INSERT INTO events (event_type, game_id, user_id, ip_address, metadata)
				 VALUES ('collection_change', ?, ?, ?, ?)`,
			)
				.bind(gameId, userId, ip, JSON.stringify({ collection_id }))
				.run();
		} catch (e) {
			logError("audit_event_log_failed", e, {
				event_type: "collection_change",
				game_id: gameId,
			});
		}
	}

	if (display_name !== undefined) {
		await env.SHARE_DB.prepare(
			"UPDATE games SET display_name = ?, updated_at = datetime('now') WHERE game_id = ?",
		)
			.bind(display_name, gameId)
			.run();
		try {
			await env.EVENTS_DB.prepare(
				`INSERT INTO events (event_type, game_id, user_id, ip_address, metadata)
				 VALUES ('name_change', ?, ?, ?, ?)`,
			)
				.bind(gameId, userId, ip, JSON.stringify({ display_name }))
				.run();
		} catch (e) {
			logError("audit_event_log_failed", e, {
				event_type: "name_change",
				game_id: gameId,
			});
		}
	}

	if (uploaderChange) {
		await env.SHARE_DB.batch([
			env.SHARE_DB.prepare(
				`UPDATE games SET user_nation = ?, user_won = ?, updated_at = datetime('now')
				 WHERE game_id = ?`,
			).bind(
				uploaderChange.userNation,
				uploaderChange.userWon === null ? null : uploaderChange.userWon ? 1 : 0,
				gameId,
			),
			// is_uploader is the only player_summaries column the pick feeds;
			// every other one is derived from the blob and unchanged, so this
			// flips the flag instead of rebuilding the table the way
			// handleAdminReindex does.
			//
			// Clear, then set — two statements rather than one CASE, because
			// migration 0053's partial unique index is checked as each row is
			// written: a single UPDATE that moved the flag to a *lower*
			// player_index would set the new row before clearing the old one
			// and trip the index mid-statement. The batch is one transaction,
			// so no reader sees the cleared state, and an observer correction
			// is simply the clear with nothing set after it.
			env.SHARE_DB.prepare(
				`UPDATE player_summaries SET is_uploader = 0 WHERE game_id = ?`,
			).bind(gameId),
			...(uploaderChange.index === null
				? []
				: [
						env.SHARE_DB.prepare(
							`UPDATE player_summaries SET is_uploader = 1
							 WHERE game_id = ? AND player_index = ?`,
						).bind(gameId, uploaderChange.index),
					]),
		]);

		// Link the newly claimed seat's OnlineID the way the upload path
		// does — we just learned the user plays as it. Observer corrections
		// capture nothing, and ids learned from other games stay put.
		if (uploaderChange.onlineId !== null) {
			try {
				await captureOnlineIds(env, userId, [uploaderChange.onlineId]);
			} catch (e) {
				logError("capture_online_ids_failed", e, { game_id: gameId });
			}
		}

		try {
			await env.EVENTS_DB.prepare(
				`INSERT INTO events (event_type, game_id, user_id, ip_address, metadata)
				 VALUES ('uploader_change', ?, ?, ?, ?)`,
			)
				.bind(
					gameId,
					userId,
					ip,
					// The nation, never the seat's online_id — PII stays out of
					// audit metadata (cloud/src/log.ts PII_KEYS is the backstop,
					// not the first line).
					JSON.stringify({
						uploader_player_index: uploaderChange.index,
						user_nation: uploaderChange.userNation,
					}),
				)
				.run();
		} catch (e) {
			logError("audit_event_log_failed", e, {
				event_type: "uploader_change",
				game_id: gameId,
			});
		}
	}

	// Stats cache invalidation. is_public is the field that actually
	// shifts the public-scope bundle, but invalidating unconditionally
	// keeps the call site simple and the KV churn is negligible
	// (rename/move both delete the bundle and the next read recomputes).
	// Caught because the patch is already written.
	try {
		await invalidateStatsCache(env, { kind: "user", user_id: userId }, ctx);
	} catch (e) {
		logError("stats_cache_invalidate_failed", e, { game_id: gameId });
	}

	return jsonResponse(
		{
			game_id: gameId,
			...(is_public !== undefined ? { is_public } : {}),
			...(collection_id !== undefined ? { collection_id } : {}),
			...(display_name !== undefined ? { display_name } : {}),
			...(uploaderChange
				? {
						uploader_player_index: uploaderChange.index,
						user_nation: uploaderChange.userNation,
						user_won: uploaderChange.userWon,
					}
				: {}),
		},
		200,
		cors,
	);
}

export async function handleGameDelete(
	gameId: string,
	request: Request,
	env: GamesEnv,
	ctx: ExecutionContext,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);

	const session = await sessionFromRequest(env, request);
	if (!session) return errorResponse("Unauthorized", 401, cors, "UNAUTHORIZED");
	const userId = session.data.user_id;

	const row = await env.SHARE_DB.prepare(
		"SELECT user_id FROM games WHERE game_id = ?",
	)
		.bind(gameId)
		.first<{ user_id: string }>();
	if (!row) return errorResponse("Not found", 404, cors, "NOT_FOUND");
	if (row.user_id !== userId) {
		return errorResponse("Forbidden", 403, cors, "FORBIDDEN");
	}

	// Tournament linkage: the status of any tournament this game is linked
	// to. Active linkage blocks the delete (mirrors handleGamePatch —
	// without this guard, the D1 DELETE aborts on the
	// tournament_matches.game_id FK while the R2 deletes have already
	// succeeded). Once a tournament reaches 'complete', migration 0013's
	// trigger nulls the match's game_id so the DELETE proceeds cleanly.
	const linkRows = await env.SHARE_DB.prepare(
		`SELECT DISTINCT t.status
		 FROM tournament_matches m
		 JOIN tournament_rounds r ON r.round_id = m.round_id
		 JOIN tournaments t ON t.tournament_id = r.tournament_id
		 WHERE m.game_id = ?`,
	)
		.bind(gameId)
		.all<{ status: string }>();
	const tournamentLinks = linkRows.results ?? [];
	if (tournamentLinks.some((t) => t.status !== "complete")) {
		return errorResponse(
			"Game is linked to an active tournament match",
			409,
			cors,
			"LINKED_TO_ACTIVE_TOURNAMENT",
		);
	}
	// A run on an open challenge holds a place on a live leaderboard (the
	// submission row would cascade away with the game); once the challenge
	// closes the board is final and the game is the owner's to remove.
	if (await isRunOnOpenChallenge(env.SHARE_DB, gameId)) {
		return openChallengeRunResponse(cors);
	}

	// R2 cleanup first (hardest to undo); D1 cascade handles dependents.
	const endDeletes = beginR2Op();
	try {
		await Promise.all([
			env.SHARE_BUCKET.delete(`games/${gameId}.json.gz`),
			env.SHARE_BUCKET.delete(`saves/${gameId}.zip`),
		]);
	} catch (e) {
		logError("r2_delete_failed", e, { game_id: gameId });
	} finally {
		endDeletes();
	}
	// The screenshots live in their own bucket under one prefix per game, so
	// they are a list-and-delete rather than two more fixed keys. Their D1
	// rows cascade with the game; the objects don't — and unlike the two blobs
	// above, the objects are public and edge-cached, so deleting them is not
	// enough on its own. deleteGameScreenshots purges both URLs of everything
	// it lists; without that the images of a deleted game keep being served
	// for up to the 30-day Edge TTL.
	await deleteGameScreenshots(env, gameId);
	await removeMapPicture(env, gameId);

	await env.SHARE_DB.prepare("DELETE FROM games WHERE game_id = ?")
		.bind(gameId)
		.run();

	const ip = request.headers.get("CF-Connecting-IP");
	try {
		await env.EVENTS_DB.prepare(
			`INSERT INTO events (event_type, game_id, user_id, ip_address)
			 VALUES ('delete', ?, ?, ?)`,
		)
			.bind(gameId, userId, ip)
			.run();
	} catch (e) {
		logError("audit_event_log_failed", e, {
			event_type: "delete",
			game_id: gameId,
		});
	}

	// Stats cache invalidation — the owner's bundle drops a game. Caught
	// because the game is already deleted.
	try {
		await invalidateStatsCache(env, { kind: "user", user_id: userId }, ctx);
	} catch (e) {
		logError("stats_cache_invalidate_failed", e, { game_id: gameId });
	}

	return new Response(null, { status: 204, headers: cors });
}

// GET /v1/games/:id/download — the save .zip from R2.
//
// Auth model (decided in design discussion, not the original spec):
//   - Auth required (any logged-in user, not just owner).
//   - Game must be is_public = TRUE OR requester is owner.
//   - 404 on signed-in non-owner of a private game (don't leak existence;
//     mirrors the JSON GET path).
//   - 401 on anonymous. A signed-out viewer's click opens the frontend's
//     sign-in dialog without a request, and a 401 from an expired session
//     opens the same dialog.
//   - A non-owner gets every <Player> Email blanked (player-email.ts). The
//     owner gets the stored bytes, because a bulk reparse posts back what
//     this returns (BulkReparseModal.svelte) and the dedup key is their hash.
//
// Why not anonymous: the JSON GET strips player_roster.online_id for
// anonymous viewers (PII), but the ZIP keeps the XML's OnlineIDs intact.
// Letting anonymous download would undo the strip via this route.
// Auth-gating preserves that PII and gives us a per-user audit trail.
export async function handleGameDownload(
	gameId: string,
	request: Request,
	env: GamesEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);

	const session = await sessionFromRequest(env, request);
	if (!session) return errorResponse("Unauthorized", 401, cors, "UNAUTHORIZED");
	const userId = session.data.user_id;

	const row = await env.SHARE_DB.prepare(
		"SELECT user_id, is_public, game_name, display_name FROM games WHERE game_id = ?",
	)
		.bind(gameId)
		.first<{
			user_id: string;
			is_public: number;
			game_name: string | null;
			display_name: string | null;
		}>();
	if (!row) return errorResponse("Not found", 404, cors, "NOT_FOUND");

	const isOwner = row.user_id === userId;
	const isPublic = row.is_public === 1;
	if (!isOwner && !isPublic) {
		// Don't leak existence — same shape as a genuine 404.
		return errorResponse("Not found", 404, cors, "NOT_FOUND");
	}

	const ip = getClientIp(request);
	const rl = await enforceDownloadRateLimit(env, userId, ip, cors);
	if (rl) return rl;

	// Deliberately NOT routed through the blob cache (unlike the parsed blob in
	// handleGameDetail). Caching means buffering or teeing the body, which
	// costs the owner's streaming guarantee at the 50MB ceiling — and downloads
	// are an explicit, rate-limited user action, not the repeat traffic the
	// cache exists for. See cloud/src/blob-cache.ts.
	const zip = await readZipDownload(env, `saves/${gameId}.zip`, !isOwner, cors);
	if (!zip) return errorResponse("Save missing", 404, cors, "BLOB_MISSING");

	// Prefer the owner's renamed title for the downloaded filename so the
	// .zip matches what they see in the UI; fall back to the save's original
	// game_name (which is what Old World wrote into the file).
	const filename = buildSaveFilename(row.display_name ?? row.game_name, gameId);

	// Audit event — fire-and-forget so a logging hiccup doesn't 500 the
	// download. Caught + logged in case of error. A refused download is
	// recorded too. The download budget counts these rows, and the refusal
	// still read the whole archive.
	env.EVENTS_DB.prepare(
		`INSERT INTO events (event_type, game_id, user_id, ip_address, metadata)
		 VALUES ('download', ?, ?, ?, ?)`,
	)
		.bind(gameId, userId, ip, JSON.stringify(downloadEventMetadata(zip)))
		.run()
		.catch((e: unknown) => {
			logError("audit_event_log_failed", e, {
				event_type: "download",
				game_id: gameId,
			});
		});

	if (zip instanceof Response) return zip;
	return zipResponse(zip, filename, cors);
}

// The download budget: per-user limit (meaningful — auth-bound) + per-IP
// backstop. Shared by every download that records a `download` event, so
// they draw on one budget.
export async function enforceDownloadRateLimit(
	env: GamesEnv,
	userId: string,
	ip: string | null,
	cors: Record<string, string>,
): Promise<Response | null> {
	if (
		(await countEventsSince(env.EVENTS_DB, "download", "user_id", userId)) >=
		PER_USER_DOWNLOADS_PER_HOUR
	) {
		return errorResponse(
			"Per-user download limit exceeded",
			429,
			cors,
			"RATE_LIMIT_USER",
		);
	}
	if (
		ip &&
		(await countEventsSince(env.EVENTS_DB, "download", "ip_address", ip)) >=
			PER_IP_DOWNLOADS_PER_HOUR
	) {
		return errorResponse(
			"Per-IP download limit exceeded",
			429,
			cors,
			"RATE_LIMIT_IP",
		);
	}
	return null;
}

// A save ZIP download's body: an R2 object streamed as stored, or an archive
// read whole and blanked.
interface ZipBody {
	body: ReadableStream | Uint8Array;
	size: number;
}

// The body of a save ZIP download, or null when R2 holds no object at `key`.
// `blank` is set for anyone the stored bytes are not for. The archive is then
// read whole and returned with every Player Email blanked (player-email.ts).
// An archive the blanking cannot read is a 500 and never the stored bytes, so
// a failure cannot hand another user an address. The owner's download and the
// admin download serve the stored bytes. Every other path that serves a save
// ZIP goes through this with `blank` set.
export async function readZipDownload(
	env: GamesEnv,
	key: string,
	blank: boolean,
	cors: Record<string, string>,
): Promise<ZipBody | Response | null> {
	if (!blank) return streamZipFromR2(env, key);
	const endR2 = beginR2Op();
	let stored: Uint8Array | null;
	try {
		const obj = await env.SHARE_BUCKET.get(key);
		stored = obj ? new Uint8Array(await obj.arrayBuffer()) : null;
	} finally {
		endR2();
	}
	if (!stored) return null;
	try {
		const zip = blankPlayerEmails(stored);
		return { body: zip, size: zip.byteLength };
	} catch (e) {
		if (!(e instanceof SaveArchiveError)) throw e;
		logError("save_archive_unreadable", e, { r2_key: key });
		return errorResponse("Save unreadable", 500, cors, "SAVE_UNREADABLE");
	}
}

// The size and outcome a download event records for readZipDownload's
// result: the bytes served, or 0 and the refusal's code. Shared so every
// caller of readZipDownload records the same fields.
export function downloadEventMetadata(zip: ZipBody | Response): {
	size: number;
	refused?: "SAVE_UNREADABLE";
} {
	return zip instanceof Response
		? { size: 0, refused: "SAVE_UNREADABLE" }
		: { size: zip.size };
}

// The stored save ZIP at `key`, unread, or null when R2 holds no object
// there. obj.body is a ReadableStream — no buffering, memory-safe even at the
// 50MB R2 ceiling. Which also means no blob_cache tag and an unmeasurable
// duration: the body crosses to the client after emitAccessLog has fired, so
// the route logs r2_ms 0 while moving the largest objects in the app. r2_op
// says which of the two "no R2 work" shapes the line actually is.
async function streamZipFromR2(
	env: GamesEnv,
	key: string,
): Promise<R2ObjectBody | null> {
	setLogField("r2_op", "streamed");
	return await env.SHARE_BUCKET.get(key);
}

// A ZIP as an attachment. Access-Control-Expose-Headers is set per-response
// (not in the global CORS helper) so cross-origin JS in the browser can read
// Content-Disposition to pick the filename. A caller can pass its own
// `cacheControl`. A caller that writes its archive as the response streams,
// such as the article export, has no size to send as Content-Length.
export function zipResponse(
	zip: { body: ReadableStream | Uint8Array; size?: number },
	filename: string,
	cors: Record<string, string>,
	cacheControl = "private, max-age=300",
): Response {
	return new Response(zip.body, {
		status: 200,
		headers: {
			"Content-Type": "application/zip",
			...(zip.size != null ? { "Content-Length": String(zip.size) } : {}),
			"Content-Disposition": buildContentDisposition(filename),
			"Cache-Control": cacheControl,
			...cors,
			Vary: "Cookie, Origin",
			"Access-Control-Expose-Headers": "Content-Disposition",
		},
	});
}

// Lists every game in the session user's own library whose stored
// parser_version differs from the supplied current version. Drives the
// account-page bulk reparse. Unlike handleGameList this is not paginated —
// reparse must cover the whole library, not just the first page. Mirrors
// handleAdminListOutOfDate but scoped to the session user (no cross-user join).
export async function handleGamesOutOfDate(
	request: Request,
	env: GamesEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const session = await sessionFromRequest(env, request);
	if (!session) {
		return errorResponse("Unauthorized", 401, cors, "UNAUTHORIZED");
	}
	const url = new URL(request.url);
	const version = url.searchParams.get("version");
	if (!version) {
		return errorResponse(
			"Missing 'version' query param",
			400,
			cors,
			"INVALID_QUERY",
		);
	}
	// parser_version is NOT NULL (migration 0002), so the plain `!= ?`
	// predicate matches every out-of-date row.
	const rows = await env.SHARE_DB.prepare(
		`SELECT game_id, game_name, display_name, save_date, total_turns,
		        user_nation, user_won, winner_nation, victory_type, map_size,
		        is_public, collection_id, created_at, parser_version,
		        ${uploaderPlayerIndexSql("games")} AS uploader_player_index
		 FROM games
		 WHERE user_id = ? AND parser_version != ?
		 ORDER BY created_at DESC`,
	)
		.bind(session.data.user_id, version)
		.all<{
			game_id: string;
			game_name: string | null;
			display_name: string | null;
			save_date: string | null;
			total_turns: number;
			user_nation: string | null;
			user_won: number | null;
			winner_nation: string | null;
			victory_type: string | null;
			map_size: string | null;
			is_public: number;
			collection_id: number | null;
			created_at: string;
			parser_version: string;
			uploader_player_index: number | null;
		}>();
	const games = (rows.results ?? []).map((r) => ({
		game_id: r.game_id,
		game_name: r.game_name,
		display_name: r.display_name,
		save_date: r.save_date,
		total_turns: r.total_turns,
		user_nation: r.user_nation,
		// The seat the uploader claimed, which the reparse re-sends so the
		// same player (or observer) is re-claimed. Null = observer upload.
		uploader_player_index: r.uploader_player_index,
		user_won: coerceD1Bool(r.user_won),
		winner_nation: r.winner_nation,
		victory_type: r.victory_type,
		map_size: r.map_size,
		is_public: r.is_public === 1,
		collection_id: r.collection_id,
		created_at: r.created_at,
		parser_version: r.parser_version,
	}));
	return jsonResponse({ games, total: games.length }, 200, cors);
}

// ---------- Admin handlers ----------
//
// Gated by isSiteAdmin (Discord-ID match against ADMIN_DISCORD_ID secret).
// Failure returns 404 (not 403) so endpoint existence doesn't leak to
// non-admins. Used by /admin's Reparse tab to drive a bulk re-parse over every
// out-of-date game across all users, optionally narrowed to one owner,
// tournament, or upload-date range (parseAdminGameFilter).

export async function handleAdminListOutOfDate(
	request: Request,
	env: GamesEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const session = await sessionFromRequest(env, request);
	if (!(await isSiteAdmin(env, session))) {
		return errorResponse("Not found", 404, cors, "NOT_FOUND");
	}
	const url = new URL(request.url);
	const version = url.searchParams.get("version");
	if (!version) {
		return errorResponse(
			"Missing 'version' query param",
			400,
			cors,
			"INVALID_QUERY",
		);
	}
	const parsed = parseAdminGameFilter(url);
	if (!parsed.ok) {
		return errorResponse(parsed.message, 400, cors, "INVALID_QUERY");
	}
	const filter = buildAdminGameFilterWhere(parsed.filter);
	const rows = await env.SHARE_DB.prepare(
		`SELECT g.game_id, g.user_id, g.game_name, g.display_name, g.save_date,
		        g.total_turns, g.user_nation, g.user_won, g.winner_nation,
		        g.victory_type, g.map_size, g.is_public, g.collection_id,
		        g.created_at, g.parser_version,
		        ${uploaderPlayerIndexSql("g")} AS uploader_player_index,
		        ${displayNameSql("u")} AS owner_display_name
		 FROM games g
		 JOIN users u ON g.user_id = u.user_id
		 WHERE g.parser_version != ?${filter.clause}
		 ORDER BY g.created_at DESC`,
	)
		.bind(version, ...filter.binds)
		.all<{
			game_id: string;
			user_id: string;
			game_name: string | null;
			display_name: string | null;
			save_date: string | null;
			total_turns: number;
			user_nation: string | null;
			user_won: number | null;
			winner_nation: string | null;
			victory_type: string | null;
			map_size: string | null;
			is_public: number;
			collection_id: number | null;
			created_at: string;
			parser_version: string;
			uploader_player_index: number | null;
			owner_display_name: string;
		}>();
	const games = (rows.results ?? []).map((r) => ({
		game_id: r.game_id,
		user_id: r.user_id,
		owner_display_name: r.owner_display_name,
		game_name: r.game_name,
		display_name: r.display_name,
		save_date: r.save_date,
		total_turns: r.total_turns,
		user_nation: r.user_nation,
		// The seat the uploader claimed, which the reparse re-sends so the
		// same player (or observer) is re-claimed. Null = observer upload.
		uploader_player_index: r.uploader_player_index,
		user_won: coerceD1Bool(r.user_won),
		winner_nation: r.winner_nation,
		victory_type: r.victory_type,
		map_size: r.map_size,
		is_public: r.is_public === 1,
		collection_id: r.collection_id,
		created_at: r.created_at,
		parser_version: r.parser_version,
	}));
	return jsonResponse({ games }, 200, cors);
}

export async function handleAdminDownload(
	gameId: string,
	request: Request,
	env: GamesEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const session = await sessionFromRequest(env, request);
	if (!(await isSiteAdmin(env, session))) {
		return errorResponse("Not found", 404, cors, "NOT_FOUND");
	}
	const row = await env.SHARE_DB.prepare(
		"SELECT game_name, display_name FROM games WHERE game_id = ?",
	)
		.bind(gameId)
		.first<{ game_name: string | null; display_name: string | null }>();
	if (!row) return errorResponse("Not found", 404, cors, "NOT_FOUND");

	// Streams the stored bytes, like an owner's download.
	const obj = await streamZipFromR2(env, `saves/${gameId}.zip`);
	if (!obj) return errorResponse("Save missing", 404, cors, "BLOB_MISSING");

	const filename = buildSaveFilename(row.display_name ?? row.game_name, gameId);
	return zipResponse(obj, filename, cors, "private, max-age=0");
}

// One of the admin endpoints reachable without a session: `./per-ankh
// admin reparse-all` parses saves headless and posts the result here, so it
// authenticates with ADMIN_CLI_TOKEN (siteAdminActor, cloud/src/admin.ts).
// Both credentials converge on the same override, so everything downstream
// (rate-limit skip, admin_reimport audit, screenshot restore) is shared rather
// than mirrored.
export async function handleAdminReparseUpload(
	targetUserId: string,
	request: Request,
	env: GamesEnv,
	ctx: ExecutionContext,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const session = await sessionFromRequest(env, request);
	const actor = await siteAdminActor(env, request, session);
	if (!actor) return errorResponse("Not found", 404, cors, "NOT_FOUND");
	return handleGameUpload(request, env, ctx, {
		targetUserId,
		actingAdminUserId: actor.userId,
		actingVia: actor.via,
	});
}

// List game ids + display labels for the admin reindex sweep. Unlike the
// reparse list (which filters by stale parser_version), reindex applies to
// every game — re-running the D1 pivot from each blob is idempotent. The
// optional owner / tournament / created_at filters (shared with the reparse
// list) narrow that to one section of the corpus per sweep.
export async function handleAdminListAllGames(
	request: Request,
	env: GamesEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const session = await sessionFromRequest(env, request);
	if (!(await isSiteAdmin(env, session))) {
		return errorResponse("Not found", 404, cors, "NOT_FOUND");
	}
	const url = new URL(request.url);
	const parsed = parseAdminGameFilter(url);
	if (!parsed.ok) {
		return errorResponse(parsed.message, 400, cors, "INVALID_QUERY");
	}
	const filter = buildAdminGameFilterWhere(parsed.filter);
	const rows = await env.SHARE_DB.prepare(
		`SELECT g.game_id, g.game_name, g.display_name
		 FROM games g
		 ${filter.where}
		 ORDER BY g.created_at DESC`,
	)
		.bind(...filter.binds)
		.all<{
			game_id: string;
			game_name: string | null;
			display_name: string | null;
		}>();
	const games = (rows.results ?? []).map((r) => ({
		game_id: r.game_id,
		game_name: r.display_name ?? r.game_name,
	}));
	return jsonResponse({ games }, 200, cors);
}

// Reindex a single game from its stored R2 blob — re-runs the D1 pivot
// (player_summaries, game_player_turn, tech_events, law_events) without
// re-parsing or touching R2. Unlike the reparse path (which goes through
// handleGameUpload + INSERT OR REPLACE on the games row), this leaves the
// games row's identity and owner state — created_at, is_public, display_name,
// user_nation/won — untouched: it deletes and rebuilds the derived child rows,
// and rewrites only the games column derived from the blob alone that a
// backfill needs (turn_style). Used to backfill columns added after a game
// was uploaded (e.g. game_player_turn.points). Audited as 'admin_reindex'.
//
// Also reachable without a session: `./per-ankh admin
// reindex-all` posts here with ADMIN_CLI_TOKEN (siteAdminActor,
// cloud/src/admin.ts), the same credential the reparse sweep uses.
export async function handleAdminReindex(
	gameId: string,
	request: Request,
	env: GamesEnv,
	ctx: ExecutionContext,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const session = await sessionFromRequest(env, request);
	const actor = await siteAdminActor(env, request, session);
	if (!actor) return errorResponse("Not found", 404, cors, "NOT_FOUND");

	// Confirm the game exists and capture its owner + winner for the rebuild
	// and the audit trail.
	const gameRow = await env.SHARE_DB.prepare(
		"SELECT user_id FROM games WHERE game_id = ?",
	)
		.bind(gameId)
		.first<{ user_id: string }>();
	if (!gameRow) return errorResponse("Not found", 404, cors, "NOT_FOUND");

	// Recover the uploader's player_index from the existing summaries so the
	// rebuilt is_uploader flags match the original upload. Observer uploads
	// have no is_uploader row → uploaderIndex stays null.
	const uploaderIndex = await loadUploaderSeat(env.SHARE_DB, gameId);

	// Read the parsed blob. Uncached, like the owner branch of the detail
	// endpoint — a rebuild has to read the bytes R2 holds now.
	const blob = await readGameBlobUncached(env.SHARE_BUCKET, gameId);
	if (!blob) {
		return errorResponse("Blob missing", 404, cors, "BLOB_MISSING");
	}

	// Delete-then-rebuild all derived child tables in a single batch. The
	// games row is never INSERT OR REPLACEd, so its ON DELETE CASCADE doesn't
	// fire — these explicit DELETEs are what clear the prior child rows.
	//
	// The games row itself is touched for two reasons. `updated_at` means
	// "anything about this game changed", the sense `tournaments.updated_at`
	// already has (bumpTournamentUpdatedAt). A reindex rewrites
	// player_summaries and game_player_turn, which is what the link-preview
	// card is drawn from and what backfills vp_series/momentum_series for an
	// older game — so the operation most likely to turn "no sparkline" into
	// "sparkline" is exactly the one a key built on updated_at must not miss.
	// And the turn style is read from the blob the way buildGameRow reads it,
	// so the sweep that backfills each seat's turn position backfills the
	// game setting it is read beside.
	const statements: D1PreparedStatement[] = [
		env.SHARE_DB.prepare(
			`UPDATE games SET updated_at = datetime('now'), turn_style = ?
			 WHERE game_id = ?`,
		).bind(blobTurnStyle(blob), gameId),
		env.SHARE_DB.prepare("DELETE FROM player_summaries WHERE game_id = ?").bind(
			gameId,
		),
		env.SHARE_DB.prepare("DELETE FROM game_player_turn WHERE game_id = ?").bind(
			gameId,
		),
		env.SHARE_DB.prepare("DELETE FROM tech_events WHERE game_id = ?").bind(
			gameId,
		),
		env.SHARE_DB.prepare("DELETE FROM tech_draws WHERE game_id = ?").bind(
			gameId,
		),
		env.SHARE_DB.prepare("DELETE FROM law_events WHERE game_id = ?").bind(
			gameId,
		),
		env.SHARE_DB.prepare("DELETE FROM wonder_events WHERE game_id = ?").bind(
			gameId,
		),
		env.SHARE_DB.prepare("DELETE FROM game_wonder_pool WHERE game_id = ?").bind(
			gameId,
		),
		env.SHARE_DB.prepare(
			"DELETE FROM player_family_cities WHERE game_id = ?",
		).bind(gameId),
		env.SHARE_DB.prepare("DELETE FROM leader_reigns WHERE game_id = ?").bind(
			gameId,
		),
		env.SHARE_DB.prepare(
			"DELETE FROM player_units_produced WHERE game_id = ?",
		).bind(gameId),
		env.SHARE_DB.prepare("DELETE FROM promotion_picks WHERE game_id = ?").bind(
			gameId,
		),
		env.SHARE_DB.prepare(
			"DELETE FROM player_achievements WHERE game_id = ?",
		).bind(gameId),
		env.SHARE_DB.prepare("DELETE FROM mercenary_events WHERE game_id = ?").bind(
			gameId,
		),
		...buildSummaryStatements(env.SHARE_DB, {
			gameId,
			blob,
			uploaderIndex,
		}),
		...buildGamePlayerTurnStatements(env.SHARE_DB, gameId, blob),
		...buildFamilyCityStatements(env.SHARE_DB, gameId, blob),
		...buildLeaderReignStatements(env.SHARE_DB, gameId, blob),
		...buildTechEventStatements(env.SHARE_DB, gameId, blob),
		...buildTechDrawStatements(env.SHARE_DB, gameId, blob),
		...buildLawEventStatements(env.SHARE_DB, gameId, blob),
		...buildWonderEventStatements(env.SHARE_DB, gameId, blob),
		...buildWonderPoolStatements(env.SHARE_DB, gameId, blob),
		...buildPlayerUnitsProducedStatements(env.SHARE_DB, gameId, blob),
		...buildPromotionPickStatements(env.SHARE_DB, gameId, blob),
		...buildPlayerAchievementStatements(env.SHARE_DB, gameId, blob),
		...buildMercenaryEventStatements(env.SHARE_DB, gameId, blob),
	];

	try {
		await env.SHARE_DB.batch(statements);
	} catch (e) {
		logError("admin_reindex_failed", e, { game_id: gameId });
		return errorResponse("Reindex failed", 500, cors, "REINDEX_FAILED");
	}

	const ip = getClientIp(request);
	try {
		await env.EVENTS_DB.prepare(
			`INSERT INTO events (event_type, game_id, user_id, ip_address, metadata)
			 VALUES (?, ?, ?, ?, ?)`,
		)
			.bind(
				"admin_reindex",
				gameId,
				gameRow.user_id,
				ip,
				JSON.stringify({
					acting_user_id: actor.userId,
					acting_via: actor.via,
				}),
			)
			.run();
	} catch (e) {
		logError("audit_event_log_failed", e, {
			event_type: "admin_reindex",
			game_id: gameId,
		});
	}

	// Stats cache invalidation, every corpus — the rebuild above rewrote
	// game_player_turn, which is what all three bundles aggregate, and this
	// game is counted by its owner's, by whatever tournament linked it, and by
	// the global slices. None of those keys drift on a reindex (see
	// invalidateStatsCache), so without this a column backfilled by a sweep
	// stays invisible for the full 24h TTL: the pre-sweep entry keeps being
	// served, and a band that is all-null only because the sweep hasn't landed
	// reads as a corpus with nothing to show. Caught because the rebuild is
	// already committed.
	try {
		await invalidateStatsCache(env, { kind: "all" }, ctx);
	} catch (e) {
		logError("stats_cache_invalidate_failed", e, { game_id: gameId });
	}

	return jsonResponse({ reindexed: true }, 200, cors);
}
