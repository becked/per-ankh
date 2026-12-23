// Admin-only tournament endpoints. All require a tournament_admins row for
// the target tournament; the helper requireTournamentAdmin returns 403
// otherwise. handleCreateTournament is the one exception that doesn't gate
// on requireTournamentAdmin — it only requires a session, and inserts the
// caller's user_id into tournament_admins as part of the create batch.
// Granting admin to a second user on an existing tournament is CLI-only.
//
// handlePatchMatchSchedule is the second exception: it accepts a tournament
// admin OR either participant in the match (via authedMatchScheduler), so a
// player can schedule their own upcoming game without an admin.

import { nanoid } from "nanoid";
import * as v from "valibot";
import {
	AddRoundMatchSchema,
	BulkCreateSlotsSchema,
	CreateTournamentSchema,
	GrantAdminSchema,
	PatchMatchSchema,
	PatchMatchMapSchema,
	PatchMatchPartsSchema,
	PatchSlotSchema,
	SwapSlotsSchema,
	PatchTournamentSchema,
	PostToDiscordSchema,
	ReorderSlotsSchema,
	TransitionChampionshipSchema,
} from "../schemas/tournament";
import { sessionFromRequest, type SessionEnv } from "../session";
import { isSiteAdmin } from "../admin";
import { buildAvatarUrl } from "../auth";
import { displayNameSql } from "../identity";
import {
	cloudCorsHeaders,
	errorResponse,
	isUniqueViolation,
	jsonResponse,
	parseJsonBody,
} from "../util";
import { countEventsSince } from "../games";
import { logError } from "../log";
import {
	TOURNAMENT_ADMIN_ACTIONS_PER_HOUR,
	TOURNAMENT_CREATE_PER_USER_PER_HOUR,
	TOURNAMENT_SCHEDULE_ACTIONS_PER_HOUR,
} from "./limits";
import {
	buildChampionshipRound1,
	championshipRoundMatchCount,
	championshipShape,
	fedChampionshipMatch,
	readyChampionshipMatches,
	type BracketPosition,
} from "./bracket";
import {
	assignChampionshipMatchMap,
	assignMapsToPairings,
	assignMap,
	indexChampionshipSlotsBySwissSlot,
	scriptsUsedInRound,
	withSwissMapHistory,
} from "./maps";
import { pairSwissRound, type Pairing } from "./pairing";
import { createRng } from "./rng";
import {
	autoChampionshipSeedOrder,
	computeRecord,
	computeStandings,
	rankStandings,
} from "./standings";
import { AuthzError, isTournamentBeta, requireTournamentAdmin } from "./authz";
import {
	bumpTournamentUpdatedAt,
	inheritedMatchIdsBySlot,
	isMatchParticipant,
	loadMatch,
	loadMatchInTournament,
	loadMatches,
	loadRound,
	loadAdminRoster,
	loadDiscordConfig,
	loadRounds,
	loadSlot,
	loadSlotInTournament,
	loadSlots,
	loadTournamentById,
	loadTournamentByIdOrSlug,
	loadTournamentBySlug,
	MapConfigError,
	matchRowToRef,
	parseMapPool,
	parseParts,
	slotRowToRef,
	syncMatchCasters,
	tournamentConfig,
	type MatchPart,
	type MatchPartCaster,
	type MatchPartStream,
	type MatchRow,
	type RoundRow,
	type SlotRow,
	type TournamentEnv,
	type TournamentRow,
} from "./data";
import {
	championshipRoundCount,
	lockAfterRevert,
	lockAfterScheduleEdit,
} from "./predictions";
import {
	CANONICAL_MAP_OPTIONS,
	CANONICAL_MAP_OPTION_DEFAULTS,
	CANONICAL_SCRIPT_OPTIONS,
} from "./canonical-map-options";
import { scriptOptionsKey } from "./canonical-maps";
import { tournamentNotFound } from "./public";
import type {
	Division,
	MapPoolEntry,
	MatchRef,
	MatchStatus,
	SlotRef,
} from "./types";
import type { EventsEnv } from "../d1";
import type { GuildGateEnv } from "../discord-guild";
import { sendDailyPostNow } from "./discord-posts";

// ---------- Map-pool helpers ----------

// Shape of a map_pool entry as it arrives from the schema (id optional — the
// maps panel sends new entries without one).
type MapPoolEntryInput = {
	id?: string;
	script: string;
	options?: Record<string, string | boolean>;
};

// Validate one instance's options against its script's applicable set + the
// canonical manifest. Returns the cleaned options on success.
function validateInstanceOptions(
	script: string,
	options: Record<string, string | boolean>,
):
	| { ok: true; value: Record<string, string | boolean> }
	| {
			ok: false;
			message: string;
	  } {
	const applicable = CANONICAL_SCRIPT_OPTIONS[scriptOptionsKey(script)];
	if (!applicable) {
		return {
			ok: false,
			message: `script "${script}" has no known options manifest`,
		};
	}
	const applicableSet = new Set(applicable);
	const cleaned: Record<string, string | boolean> = {};
	for (const [optKey, optVal] of Object.entries(options)) {
		if (!applicableSet.has(optKey)) {
			return {
				ok: false,
				message: `option "${optKey}" does not apply to script "${script}"`,
			};
		}
		const def = CANONICAL_MAP_OPTIONS[optKey];
		if (!def) {
			return {
				ok: false,
				message: `option "${optKey}" is not a canonical map option`,
			};
		}
		if (def.kind === "toggle") {
			if (typeof optVal !== "boolean") {
				return {
					ok: false,
					message: `option "${optKey}" expects boolean, got ${typeof optVal}`,
				};
			}
			cleaned[optKey] = optVal;
		} else {
			if (typeof optVal !== "string") {
				return {
					ok: false,
					message: `option "${optKey}" expects string choice, got ${typeof optVal}`,
				};
			}
			if (!def.choices.includes(optVal)) {
				return {
					ok: false,
					message: `option "${optKey}" got invalid choice "${optVal}"`,
				};
			}
			cleaned[optKey] = optVal;
		}
	}
	return { ok: true, value: cleaned };
}

// Pre-populate every applicable option for a script with the instance's value
// (when set) or the XML default — mirrors the in-game lobby, which shows all
// options. Drops options that don't apply. Assumes `options` is already
// validated by validateInstanceOptions.
function reconcileInstanceOptions(
	script: string,
	options: Record<string, string | boolean>,
): Record<string, string | boolean> {
	const applicable = CANONICAL_SCRIPT_OPTIONS[scriptOptionsKey(script)] ?? [];
	const next: Record<string, string | boolean> = {};
	for (const optKey of applicable) {
		if (Object.prototype.hasOwnProperty.call(options, optKey)) {
			next[optKey] = options[optKey];
		} else {
			next[optKey] = CANONICAL_MAP_OPTION_DEFAULTS[optKey] ?? false;
		}
	}
	return next;
}

// Build the canonical, reconciled map_pool from validated schema input.
// Assigns an id to any entry without one (new entries from the maps panel)
// and repairs duplicate ids, then validates + reconciles each entry's options.
function buildMapPool(
	input: readonly MapPoolEntryInput[],
): { ok: true; pool: MapPoolEntry[] } | { ok: false; message: string } {
	const pool: MapPoolEntry[] = [];
	const seenIds = new Set<string>();
	for (const entry of input) {
		const valid = validateInstanceOptions(entry.script, entry.options ?? {});
		if (!valid.ok) return valid;
		let id = entry.id;
		if (!id || seenIds.has(id)) id = nanoid(12);
		seenIds.add(id);
		pool.push({
			id,
			script: entry.script,
			options: reconcileInstanceOptions(entry.script, valid.value),
		});
	}
	return { ok: true, pool };
}

// Shallow value-equality for an instance's options (keys are option zTypes,
// values are string | boolean — no nesting).
function sameOptions(
	a: Record<string, string | boolean>,
	b: Record<string, string | boolean>,
): boolean {
	const keys = Object.keys(a);
	if (keys.length !== Object.keys(b).length) return false;
	return keys.every((k) => a[k] === b[k]);
}

// Enforce the append-only rule for a started tournament's map pool: every
// existing instance must reappear in `next` unchanged (same script + options),
// and `next` may otherwise add new instances. Returns a human-readable reason
// on violation, or null if `next` is a valid append of `existing`.
function appendOnlyViolation(
	existing: MapPoolEntry[],
	next: MapPoolEntry[],
): string | null {
	const nextById = new Map(next.map((e) => [e.id, e]));
	for (const prev of existing) {
		const now = nextById.get(prev.id);
		if (!now) {
			return "Existing maps can't be removed after the tournament has started";
		}
		if (now.script !== prev.script || !sameOptions(prev.options, now.options)) {
			return "Existing maps can't be changed after the tournament has started — you can only add new maps";
		}
	}
	return null;
}

export interface TournamentAdminEnv
	extends
		TournamentEnv,
		SessionEnv,
		EventsEnv,
		Pick<GuildGateEnv, "DISCORD_BOT_TOKEN"> {
	ALLOWED_ORIGINS: string;
}

// Helper: load tournament and verify caller is an admin. Returns null on
// any failure mode after sending the appropriate response back through the
// `respond` callback pattern. Saves ~10 lines per handler.
//
// Gate order: anon → admin. Anonymous callers get 401; an authed non-admin
// gets 403 NOT_TOURNAMENT_ADMIN.
async function authedTournament(
	tournamentId: string,
	request: Request,
	env: TournamentAdminEnv,
): Promise<
	| { ok: true; tournament: TournamentRow; userId: string }
	| { ok: false; response: Response }
> {
	const cors = cloudCorsHeaders(env, request);
	const session = await sessionFromRequest(env, request);
	if (!session) {
		return {
			ok: false,
			response: errorResponse(
				"Authentication required",
				401,
				cors,
				"UNAUTHORIZED",
			),
		};
	}
	try {
		await requireTournamentAdmin(env, session.data, tournamentId);
	} catch (e) {
		if (e instanceof AuthzError) {
			return {
				ok: false,
				response: errorResponse(e.message, e.status, cors, e.code),
			};
		}
		throw e;
	}
	// Per-user rate limit on admin mutations. Bounds the damage from a
	// stolen admin session (4 admins acting deliberately stay well below
	// the limit).
	const adminEventCount = await countEventsSince(
		env.EVENTS_DB,
		"tournament_admin",
		"user_id",
		session.data.user_id,
	);
	if (adminEventCount >= TOURNAMENT_ADMIN_ACTIONS_PER_HOUR) {
		return {
			ok: false,
			response: errorResponse(
				"Tournament admin rate limit exceeded",
				429,
				cors,
				"RATE_LIMIT_TOURNAMENT_ADMIN",
			),
		};
	}
	const tournament = await loadTournamentById(env, tournamentId);
	if (!tournament) {
		return { ok: false, response: tournamentNotFound(cors) };
	}
	return { ok: true, tournament, userId: session.data.user_id };
}

// Durable audit + rate-limit insert. Awaited (not fire-and-forget) so the write
// can't be canceled by response teardown on the Workers runtime — an audit log
// must not silently drop events (issue #75). Logged at the end of an admin
// handler's happy path so failed mutations don't leave audit ghosts. The
// same event_type drives the per-user rate limit (countEventsSince above),
// so every successful mutation counts toward the next hour's budget. The .catch
// stays a backstop: a failed audit must not 500 a mutation that already
// committed, but await gives the write a full chance to land first.
async function logTournamentAdminAction(
	env: TournamentAdminEnv,
	userId: string,
	tournamentId: string,
	action: string,
	extra?: Record<string, unknown>,
): Promise<void> {
	const metadata = JSON.stringify({
		action,
		tournament_id: tournamentId,
		...(extra ?? {}),
	});
	await env.EVENTS_DB.prepare(
		`INSERT INTO events (event_type, user_id, metadata)
		 VALUES ('tournament_admin', ?, ?)`,
	)
		.bind(userId, metadata)
		.run()
		.catch((e: unknown) => {
			logError("tournament_admin_audit_failed", e, {
				action,
				tournament_id: tournamentId,
				user_id: userId,
			});
		});
}

// Wrap parseMapPool so JSON-shape corruption becomes an explicit 500 with
// MAP_CONFIG_INVALID rather than propagating into assignMap as a misleading
// 500. Reachable only via direct-DB tampering — schema-validated writes always
// produce a well-formed pool. Empty pools are legal (admin can create a
// tournament without maps and pick them later); the setup → swiss transition
// rejects empty separately with MAP_CONFIG_EMPTY.
function parseMapPoolOrError(
	tournament: TournamentRow,
	cors: Record<string, string>,
): { ok: true; pool: MapPoolEntry[] } | { ok: false; response: Response } {
	try {
		return { ok: true, pool: parseMapPool(tournament) };
	} catch (e) {
		if (e instanceof MapConfigError) {
			return {
				ok: false,
				response: errorResponse(e.message, 500, cors, "MAP_CONFIG_INVALID"),
			};
		}
		throw e;
	}
}

// The write of a match's map, shared by every handler that sets one. The WHERE
// re-checks the statuses the caller read: between the read and the write an
// upload can report the match, and a reported match's map is locked. Returns
// false when the match has left those statuses; the caller answers 409.
//
// Exported for the test: the integration runner is single-threaded, so no
// request can report the match between a handler's read and this write.
export async function writeMatchMap(
	env: TournamentAdminEnv,
	matchId: string,
	entry: MapPoolEntry,
	statuses: readonly MatchStatus[],
): Promise<boolean> {
	const write = await env.SHARE_DB.prepare(
		`UPDATE tournament_matches SET map_pool_id = ?, map_script = ?
		 WHERE match_id = ? AND status IN (${statuses.map(() => "?").join(", ")})`,
	)
		.bind(entry.id, entry.script, matchId, ...statuses)
		.run();
	return write.meta.changes > 0;
}

// FSM-consistency check on Swiss thresholds. Run from create + patch.
// Returns an error message on failure, null on success.
//
// Rules:
//   1. swiss_wins_to_advance ≤ swiss_max_rounds — no one could ever clinch
//      if it took more wins than rounds.
//   2. swiss_wins_to_advance + swiss_losses_to_eliminate ≤ swiss_max_rounds + 1
//      — guarantees a player alternating W-L reaches a verdict by max_rounds.
//      Without this, some players may finish Swiss with status='active' and
//      no resolution (they would not auto-qualify into the bracket).
//
// `swiss_losses_to_eliminate ≤ swiss_max_rounds` is implied by rule 2 plus
// rule 1 (both ≥ 1).
function validateSwissThresholds(
	maxRounds: number,
	winsToAdvance: number,
	lossesToEliminate: number,
): string | null {
	if (winsToAdvance > maxRounds) {
		return `swiss_wins_to_advance (${winsToAdvance}) cannot exceed swiss_max_rounds (${maxRounds})`;
	}
	if (winsToAdvance + lossesToEliminate > maxRounds + 1) {
		return `swiss_wins_to_advance + swiss_losses_to_eliminate (${winsToAdvance + lossesToEliminate}) must be ≤ swiss_max_rounds + 1 (${maxRounds + 1}); otherwise some players may finish Swiss with no verdict`;
	}
	return null;
}

// ----------------------------------------------------------------------
// POST /v1/tournaments — anyone signed in can create a tournament.
// The creator becomes the sole tournament admin (CLI is still the only
// path for adding additional admins — out of scope until a future
// session adds a global-admin role).
// ----------------------------------------------------------------------

// Slugs that would collide with planned/anticipated frontend routes under
// /tournaments. Kept tight so we don't over-restrict legitimate naming;
// expand only when adding a real route that would conflict.
const RESERVED_SLUGS = new Set([
	"new",
	"create",
	"edit",
	"admin",
	"settings",
	"api",
]);

// Slug derivation for the no-slug create flow. Kebab-cases the name, drops
// non-[a-z0-9-] characters, collapses repeats, trims hyphens, truncates to
// 64 chars. Falls back to "tournament" if the sanitized result is empty
// (e.g. name is all emoji) — the caller then disambiguates with a suffix.
function deriveSlugFromName(name: string): string {
	const sanitized = name
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 64)
		.replace(/-+$/g, "");
	return sanitized || "tournament";
}

// Resolve a final, unique slug. Tries the base first; on collision (or if
// the base is reserved), appends "-<short_nanoid>" and retries. The retry
// loop is bounded — if 8 attempts all collide, something is very wrong
// (the suffix alphabet alone gives ~17M variants per length-4 suffix).
async function resolveSlug(
	env: TournamentAdminEnv,
	base: string,
): Promise<string | null> {
	const candidates: string[] = [];
	if (!RESERVED_SLUGS.has(base)) candidates.push(base);
	for (let i = 0; i < 8; i++) {
		const suffix = nanoid(4)
			.toLowerCase()
			.replace(/[^a-z0-9]/g, "");
		if (!suffix) continue;
		const candidate = `${base.slice(0, 64 - 1 - suffix.length)}-${suffix}`;
		if (RESERVED_SLUGS.has(candidate)) continue;
		candidates.push(candidate);
	}
	for (const candidate of candidates) {
		const taken = await loadTournamentBySlug(env, candidate);
		if (!taken) return candidate;
	}
	return null;
}

export async function handleCreateTournament(
	request: Request,
	env: TournamentAdminEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const session = await sessionFromRequest(env, request);
	if (!session) {
		return errorResponse("Authentication required", 401, cors, "UNAUTHORIZED");
	}
	// Create stays allowlist-only — the one surviving beta gate. A logged-in
	// caller who isn't on the allowlist gets a plain 403 (not the 404 the
	// hidden-feature gate used to throw).
	if (!(await isTournamentBeta(env, session.data))) {
		return errorResponse(
			"Tournament creation is limited to approved organizers",
			403,
			cors,
			"TOURNAMENT_CREATE_FORBIDDEN",
		);
	}

	// Per-user create-tournament rate limit. Bounds spam from a single
	// account; account creation itself is gated by Discord OAuth so
	// horizontal abuse costs real accounts.
	const createCount = await countEventsSince(
		env.EVENTS_DB,
		"tournament_create",
		"user_id",
		session.data.user_id,
	);
	if (createCount >= TOURNAMENT_CREATE_PER_USER_PER_HOUR) {
		return errorResponse(
			"Tournament create rate limit exceeded",
			429,
			cors,
			"RATE_LIMIT_TOURNAMENT_CREATE",
		);
	}

	const body = await parseJsonBody(request, CreateTournamentSchema, cors);
	if (!body.ok) return body.response;
	const input = body.body;

	// Slug handling diverges by caller:
	//   - Explicit slug (admin CLI): reject reserved values + collisions
	//     up-front so the operator sees the conflict immediately.
	//   - No slug (public UI): derive from name and disambiguate.
	let slug: string;
	if (input.slug !== undefined) {
		if (RESERVED_SLUGS.has(input.slug)) {
			return errorResponse(
				`Slug "${input.slug}" is reserved`,
				400,
				cors,
				"SLUG_RESERVED",
			);
		}
		const existing = await loadTournamentBySlug(env, input.slug);
		if (existing) {
			return errorResponse(
				`Slug "${input.slug}" is taken`,
				409,
				cors,
				"SLUG_TAKEN",
			);
		}
		slug = input.slug;
	} else {
		const base = deriveSlugFromName(input.name);
		const resolved = await resolveSlug(env, base);
		if (!resolved) {
			return errorResponse(
				"Could not pick a unique slug for this name",
				500,
				cors,
				"SLUG_DERIVATION_FAILED",
			);
		}
		slug = resolved;
	}

	const tournamentId = nanoid(21);
	const divA = input.division_a_name?.trim() ?? "Division A";
	const divB = input.division_b_name?.trim() ?? "Division B";
	const description = input.description?.trim() || null;
	// map_pool is optional on create — the public modal asks for name +
	// description only, leaving map selection to the tournament settings page.
	// Empty here is legal in 'setup'; the setup → swiss transition enforces
	// non-empty before match generation. Each entry's options are validated +
	// reconciled (XML defaults for unset options); ids are assigned here.
	const builtPool = buildMapPool(input.map_pool ?? []);
	if (!builtPool.ok) {
		return errorResponse(builtPool.message, 400, cors, "MAP_OPTIONS_INVALID");
	}
	const mapPool = builtPool.pool;
	const mapPoolJson = JSON.stringify(mapPool);
	// Migration defaults: 5 / 3 / 3. Mirror them here so the API returns
	// the actual stored values without a re-load round-trip on the
	// happy path (we still re-load below to get created_at/updated_at).
	const swissMaxRounds = input.swiss_max_rounds ?? 5;
	const swissWinsToAdvance = input.swiss_wins_to_advance ?? 3;
	const swissLossesToEliminate = input.swiss_losses_to_eliminate ?? 3;

	const thresholdError = validateSwissThresholds(
		swissMaxRounds,
		swissWinsToAdvance,
		swissLossesToEliminate,
	);
	if (thresholdError) {
		return errorResponse(thresholdError, 400, cors, "INVALID_THRESHOLDS");
	}

	const metadata = JSON.stringify({
		action: "tournament_created",
		tournament_id: tournamentId,
		slug,
	});

	try {
		await env.SHARE_DB.batch([
			env.SHARE_DB.prepare(
				`INSERT INTO tournaments (
				    tournament_id, slug, name, description, status,
				    division_a_name, division_b_name,
				    swiss_wins_to_advance, swiss_losses_to_eliminate, swiss_max_rounds,
				    map_pool, created_by_user_id
				 ) VALUES (?, ?, ?, ?, 'setup', ?, ?, ?, ?, ?, ?, ?)`,
			).bind(
				tournamentId,
				slug,
				input.name.trim(),
				description,
				divA,
				divB,
				swissWinsToAdvance,
				swissLossesToEliminate,
				swissMaxRounds,
				mapPoolJson,
				session.data.user_id,
			),
			env.SHARE_DB.prepare(
				`INSERT INTO tournament_admins (tournament_id, user_id) VALUES (?, ?)`,
			).bind(tournamentId, session.data.user_id),
			// The one events write still on SHARE_DB rather than EVENTS_DB
			// (see d1.ts): it's a member of this transactional batch, and the
			// slug-UNIQUE 409 below depends on the batch failing as a unit.
			// Splitting it out would let the audit row land for a tournament
			// that was never created. Safe because POST /v1/tournaments is a
			// write route and so never `staleTolerant` — SHARE_DB here is
			// always the raw primary binding.
			env.SHARE_DB.prepare(
				`INSERT INTO events (event_type, user_id, metadata)
				 VALUES ('tournament_create', ?, ?)`,
			).bind(session.data.user_id, metadata),
		]);
	} catch (e) {
		// Race: another batch landed the same slug between our pre-check
		// and the INSERT. D1 surfaces the SQLite error; identify the slug
		// UNIQUE constraint specifically to return 409.
		if (isUniqueViolation(e, "tournaments.slug")) {
			return errorResponse(`Slug "${slug}" is taken`, 409, cors, "SLUG_TAKEN");
		}
		throw e;
	}

	const created = await loadTournamentById(env, tournamentId);
	if (!created) {
		// Should never happen — we just inserted it. Surface as 500 so the
		// failure is visible rather than a confusing "success but blank
		// response".
		logError("tournament_create_post_insert_load_failed", null, {
			tournament_id: tournamentId,
		});
		return errorResponse(
			"Tournament created but failed to reload",
			500,
			cors,
			"TOURNAMENT_LOAD_FAILED",
		);
	}

	return jsonResponse(
		{
			tournament: {
				tournament_id: created.tournament_id,
				slug: created.slug,
				name: created.name,
				description: created.description,
				status: created.status,
				division_a_name: created.division_a_name,
				division_b_name: created.division_b_name,
				swiss_wins_to_advance: created.swiss_wins_to_advance,
				swiss_losses_to_eliminate: created.swiss_losses_to_eliminate,
				swiss_max_rounds: created.swiss_max_rounds,
				map_pool: mapPool,
				slot_counts: { swiss: 0, championship: 0 },
				is_viewer_admin: true,
				created_at: created.created_at,
				updated_at: created.updated_at,
			},
		},
		201,
		cors,
	);
}

// ----------------------------------------------------------------------
// PATCH /v1/tournaments/:id — edit metadata
// ----------------------------------------------------------------------

export async function handlePatchTournament(
	tournamentId: string,
	request: Request,
	env: TournamentAdminEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const a = await authedTournament(tournamentId, request, env);
	if (!a.ok) return a.response;
	const { tournament } = a;

	const body = await parseJsonBody(request, PatchTournamentSchema, cors);
	if (!body.ok) return body.response;
	const patch = body.body;

	// Swiss config is frozen once the tournament has started. The map pool is
	// not frozen outright — past 'setup' it becomes append-only (admins can add
	// maps for future rounds; see the append-only enforcement below where the
	// pool is built).
	const locked = tournament.status !== "setup";
	if (
		locked &&
		(patch.swiss_wins_to_advance !== undefined ||
			patch.swiss_losses_to_eliminate !== undefined ||
			patch.swiss_max_rounds !== undefined)
	) {
		return errorResponse(
			"Cannot edit Swiss config after the tournament has started",
			409,
			cors,
			"TOURNAMENT_LOCKED",
		);
	}

	// Opening signups only makes sense in setup. Outside setup the flag is
	// inert — handleStartTournament clears it on the transition — but a PATCH
	// that tries to reopen it after start is a bug, so reject. Closing it
	// (signups_open=false) after the fact is harmless and allowed.
	if (locked && patch.signups_open === true) {
		return errorResponse(
			"Signups can only be opened while the tournament is in setup",
			409,
			cors,
			"INVALID_PHASE",
		);
	}

	// FSM-consistency check on the effective (post-patch) thresholds. Each
	// field falls back to the existing row's value when not in the patch.
	const effMaxRounds = patch.swiss_max_rounds ?? tournament.swiss_max_rounds;
	const effWinsToAdvance =
		patch.swiss_wins_to_advance ?? tournament.swiss_wins_to_advance;
	const effLossesToEliminate =
		patch.swiss_losses_to_eliminate ?? tournament.swiss_losses_to_eliminate;
	const thresholdError = validateSwissThresholds(
		effMaxRounds,
		effWinsToAdvance,
		effLossesToEliminate,
	);
	if (thresholdError) {
		return errorResponse(thresholdError, 400, cors, "INVALID_THRESHOLDS");
	}

	// Build the post-patch map_pool when the caller provided one: validate +
	// reconcile each instance's options (XML defaults for unset options) and
	// assign ids to any new entries. Stored as JSON.
	let nextMapPoolJson: string | undefined;
	if (patch.map_pool !== undefined) {
		const built = buildMapPool(patch.map_pool);
		if (!built.ok) {
			return errorResponse(built.message, 400, cors, "MAP_OPTIONS_INVALID");
		}
		// A completed tournament has no future rounds to consume new maps and
		// nothing left to override, so the pool is frozen entirely.
		if (tournament.status === "complete") {
			return errorResponse(
				"Can't change the map pool of a completed tournament",
				409,
				cors,
				"TOURNAMENT_COMPLETE",
			);
		}
		// Otherwise past 'setup' the pool is append-only: new instances may be
		// added (future rounds pick them up at generation time, and pending
		// matches can be pointed at them via handlePatchMatchMap), but existing
		// instances must survive unchanged. Matches reference pool instances by
		// id with no per-match options snapshot (migration 0019), so editing or
		// removing a live instance would silently rewrite the config of matches
		// that reference it.
		if (locked) {
			const existing = parseMapPoolOrError(tournament, cors);
			if (!existing.ok) return existing.response;
			const violation = appendOnlyViolation(existing.pool, built.pool);
			if (violation) {
				return errorResponse(violation, 409, cors, "MAP_POOL_LOCKED");
			}
		}
		nextMapPoolJson = JSON.stringify(built.pool);
	}

	// Links are deliberately NOT phase-locked: admins add/edit them in every
	// status (e.g. a stream/VOD link mid-tournament, results after completion).
	// Already validated + trimmed by LinksSchema; just serialize the whole list.
	const nextLinksJson =
		patch.links !== undefined ? JSON.stringify(patch.links) : undefined;

	const fragments: string[] = [];
	const binds: unknown[] = [];
	for (const [key, value] of Object.entries(patch)) {
		if (value === undefined) continue;
		if (key === "map_pool" || key === "links") {
			// Skip — JSON blob fields, handled below from their *Json vars (arrays
			// can't bind to D1 directly).
			continue;
		} else if (typeof value === "boolean") {
			// SQLite has no boolean; every flag column here is INTEGER 0/1.
			fragments.push(`${key} = ?`);
			binds.push(value ? 1 : 0);
		} else {
			fragments.push(`${key} = ?`);
			binds.push(value);
		}
	}
	if (nextMapPoolJson !== undefined) {
		fragments.push("map_pool = ?");
		binds.push(nextMapPoolJson);
	}
	if (nextLinksJson !== undefined) {
		fragments.push("links = ?");
		binds.push(nextLinksJson);
	}
	if (fragments.length === 0) {
		return jsonResponse({ tournament }, 200, cors);
	}
	binds.push(tournamentId);
	await env.SHARE_DB.prepare(
		`UPDATE tournaments SET ${fragments.join(", ")}, updated_at = datetime('now') WHERE tournament_id = ?`,
	)
		.bind(...binds)
		.run();
	const updated = await loadTournamentById(env, tournamentId);
	await logTournamentAdminAction(
		env,
		a.userId,
		tournamentId,
		"tournament_patched",
		{
			fields_changed: Object.keys(patch).filter(
				(k) => patch[k as keyof typeof patch] !== undefined,
			),
		},
	);
	return jsonResponse({ tournament: updated }, 200, cors);
}

// ----------------------------------------------------------------------
// Admin roster management — GET / POST / DELETE /v1/tournaments/:id/admins
// ----------------------------------------------------------------------

// GET /v1/tournaments/:id/admins — full admin list with user_ids for the
// in-app management UI. The public detail payload exposes only display_name +
// avatar (no user_ids) for everyone; this admin-gated endpoint is the one place
// that hands out user_ids so the remove buttons have something to act on.
export async function handleListTournamentAdmins(
	tournamentId: string,
	request: Request,
	env: TournamentAdminEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const a = await authedTournament(tournamentId, request, env);
	if (!a.ok) return a.response;

	const roster = await loadAdminRoster(env, tournamentId);
	const admins = roster.map((r) => ({
		user_id: r.user_id,
		display_name: r.display_name,
		// Bare `slug` — an admin row is user-shaped (Decision 1, #186). The grant
		// response below returns the same shape and carries it too.
		slug: r.slug,
		avatar_url: buildAvatarUrl(r.discord_id, r.avatar_hash),
		is_creator: r.user_id === a.tournament.created_by_user_id,
	}));
	return jsonResponse({ admins }, 200, cors);
}

// POST /v1/tournaments/:id/admins { user_id } — grant another Per-Ankh user
// admin on this tournament. The target must already exist as a user (the
// autocomplete sources from /v1/users/search). A granted admin can act
// regardless of beta status — beta now gates only tournament creation.
export async function handleGrantTournamentAdmin(
	tournamentId: string,
	request: Request,
	env: TournamentAdminEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const a = await authedTournament(tournamentId, request, env);
	if (!a.ok) return a.response;

	const body = await parseJsonBody(request, GrantAdminSchema, cors);
	if (!body.ok) return body.response;
	const targetUserId = body.body.user_id;

	const target = await env.SHARE_DB.prepare(
		`SELECT user_id, ${displayNameSql("users")} AS display_name, slug, discord_id, avatar_hash FROM users WHERE user_id = ?`,
	)
		.bind(targetUserId)
		.first<{
			user_id: string;
			display_name: string;
			slug: string | null;
			discord_id: string;
			avatar_hash: string | null;
		}>();
	if (!target) {
		return errorResponse("User not found", 404, cors, "USER_NOT_FOUND");
	}

	// Idempotent — re-granting an existing admin is a no-op, not an error.
	await env.SHARE_DB.prepare(
		"INSERT OR IGNORE INTO tournament_admins (tournament_id, user_id) VALUES (?, ?)",
	)
		.bind(tournamentId, targetUserId)
		.run();

	await bumpTournamentUpdatedAt(env, tournamentId);
	await logTournamentAdminAction(env, a.userId, tournamentId, "admin_granted", {
		granted_user_id: targetUserId,
	});

	return jsonResponse(
		{
			admin: {
				user_id: target.user_id,
				display_name: target.display_name,
				slug: target.slug,
				avatar_url: buildAvatarUrl(target.discord_id, target.avatar_hash),
				is_creator: target.user_id === a.tournament.created_by_user_id,
			},
		},
		201,
		cors,
	);
}

// DELETE /v1/tournaments/:id/admins/:user_id — revoke an admin. The creator
// (created_by_user_id) is protected — they can't be removed via the UI, so
// every tournament always retains at least its owner.
export async function handleRevokeTournamentAdmin(
	tournamentId: string,
	targetUserId: string,
	request: Request,
	env: TournamentAdminEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const a = await authedTournament(tournamentId, request, env);
	if (!a.ok) return a.response;

	if (targetUserId === a.tournament.created_by_user_id) {
		return errorResponse(
			"The tournament creator can't be removed as an admin",
			409,
			cors,
			"CANNOT_REMOVE_CREATOR",
		);
	}

	const result = await env.SHARE_DB.prepare(
		"DELETE FROM tournament_admins WHERE tournament_id = ? AND user_id = ?",
	)
		.bind(tournamentId, targetUserId)
		.run();
	if ((result.meta?.changes ?? 0) === 0) {
		return errorResponse(
			"Not an admin of this tournament",
			404,
			cors,
			"ADMIN_NOT_FOUND",
		);
	}

	await bumpTournamentUpdatedAt(env, tournamentId);
	await logTournamentAdminAction(env, a.userId, tournamentId, "admin_revoked", {
		revoked_user_id: targetUserId,
	});
	return jsonResponse({ revoked: true }, 200, cors);
}

// ----------------------------------------------------------------------
// DELETE /v1/tournaments/:id — delete a tournament (cancel == delete)
// ----------------------------------------------------------------------

// Authorized to the tournament creator OR the global site admin — NOT plain
// tournament admins (a co-admin can run the tournament but not tear it down).
// Completed tournaments are intentionally undeletable here; they're preserved
// unless removed via `./per-ankh admin tournament delete`. The FK cascade drops
// slots/rounds/matches/admins; R2 game blobs are left intact (the participants'
// own uploads), mirroring the CLI delete.
export async function handleDeleteTournament(
	tournamentId: string,
	request: Request,
	env: TournamentAdminEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const session = await sessionFromRequest(env, request);
	if (!session) {
		return errorResponse("Authentication required", 401, cors, "UNAUTHORIZED");
	}

	const tournament = await loadTournamentById(env, tournamentId);
	if (!tournament) {
		return tournamentNotFound(cors);
	}

	const siteAdmin = await isSiteAdmin(env, session);
	if (!siteAdmin) {
		// Non-site-admins must be the tournament creator specifically (403 for
		// any other admin, including co-admins).
		if (tournament.created_by_user_id !== session.data.user_id) {
			return errorResponse(
				"Only the tournament creator or a site admin can delete a tournament",
				403,
				cors,
				"FORBIDDEN_DELETE",
			);
		}
	}

	// Completed tournaments stay CLI-only regardless of who's asking.
	if (tournament.status === "complete") {
		return errorResponse(
			"Completed tournaments can't be deleted here",
			409,
			cors,
			"CANNOT_DELETE_COMPLETED",
		);
	}

	await env.SHARE_DB.prepare("DELETE FROM tournaments WHERE tournament_id = ?")
		.bind(tournamentId)
		.run();

	// Audit. The tournament row is gone, but events.metadata is plain text
	// (not an FK), so the record survives the delete.
	await logTournamentAdminAction(
		env,
		session.data.user_id,
		tournamentId,
		"deleted",
		{
			slug: tournament.slug,
			status: tournament.status,
			by_site_admin: siteAdmin,
		},
	);
	return jsonResponse({ deleted: true }, 200, cors);
}

// ----------------------------------------------------------------------
// POST /v1/tournaments/:slug/discord-posts — send a daily Discord post now
// ----------------------------------------------------------------------

export async function handlePostToDiscord(
	idOrSlug: string,
	request: Request,
	env: TournamentAdminEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	// An unknown slug goes on to the admin check, which refuses it the way it
	// refuses an unknown id.
	const found = await loadTournamentByIdOrSlug(env, idOrSlug);
	const a = await authedTournament(
		found?.tournament_id ?? idOrSlug,
		request,
		env,
	);
	if (!a.ok) return a.response;
	const { tournament, userId } = a;
	const body = await parseJsonBody(request, PostToDiscordSchema, cors);
	if (!body.ok) return body.response;
	const { kind } = body.body;

	const config = await loadDiscordConfig(env, tournament.tournament_id);
	if (!config) {
		return errorResponse(
			"Discord posts aren't set up for this tournament",
			409,
			cors,
			"DISCORD_NOT_CONFIGURED",
		);
	}
	if (!env.DISCORD_BOT_TOKEN) {
		return errorResponse(
			"Discord posts are unavailable",
			503,
			cors,
			"DISCORD_UNAVAILABLE",
		);
	}
	const { sent, failed } = await sendDailyPostNow(
		env,
		env.DISCORD_BOT_TOKEN,
		config,
		kind,
		Date.now(),
	);
	// Counted whenever a message went out, a post that then failed partway
	// included: its pings have been sent.
	if (sent > 0) {
		await logTournamentAdminAction(
			env,
			userId,
			tournament.tournament_id,
			"discord_post_sent",
			{ kind, messages: sent },
		);
	}
	if (failed) {
		return errorResponse(
			sent > 0
				? "Discord refused part of the post"
				: "Discord refused the post",
			502,
			cors,
			"DISCORD_SEND_FAILED",
		);
	}
	return jsonResponse({ sent }, 200, cors);
}

// ----------------------------------------------------------------------
// POST /v1/tournaments/:id/slots — bulk create swiss slots
// ----------------------------------------------------------------------

export async function handleBulkCreateSlots(
	tournamentId: string,
	request: Request,
	env: TournamentAdminEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const a = await authedTournament(tournamentId, request, env);
	if (!a.ok) return a.response;
	const { tournament } = a;
	if (tournament.status !== "setup") {
		return errorResponse(
			"Slots can only be added in 'setup' status",
			409,
			cors,
			"INVALID_PHASE",
		);
	}
	const body = await parseJsonBody(request, BulkCreateSlotsSchema, cors);
	if (!body.ok) return body.response;
	const newSlots = body.body;

	// Resolve canonical identity for slots that ship a user_id (autocomplete
	// "pre-link" path). The body's discord_username is treated as a hint
	// from the client; for these slots the worker substitutes the value
	// stored on the users row so the client can't spoof a mismatched handle
	// into tournament_slots. user_ids missing from the users table are
	// rejected up front — no partial batch.
	const requestedUserIds = Array.from(
		new Set(newSlots.map((s) => s.user_id).filter((id): id is string => !!id)),
	);
	const canonicalByUserId = new Map<
		string,
		{ discord_id: string; discord_username: string }
	>();
	if (requestedUserIds.length > 0) {
		const placeholders = requestedUserIds.map(() => "?").join(",");
		const usersRes = await env.SHARE_DB.prepare(
			`SELECT user_id, discord_id, discord_username
			 FROM users
			 WHERE user_id IN (${placeholders})`,
		)
			.bind(...requestedUserIds)
			.all<{
				user_id: string;
				discord_id: string;
				discord_username: string | null;
			}>();
		for (const row of usersRes.results ?? []) {
			if (row.discord_username) {
				canonicalByUserId.set(row.user_id, {
					discord_id: row.discord_id,
					discord_username: row.discord_username,
				});
			}
		}
		for (const id of requestedUserIds) {
			if (!canonicalByUserId.has(id)) {
				// Either no users row, or that row has discord_username=NULL
				// (legacy user who hasn't logged in since migration 0016). Both
				// block pre-linking — admin should fall back to free-text and
				// let the user claim at next login.
				return errorResponse(
					`Unknown or unlinkable user_id: ${id}`,
					400,
					cors,
					"INVALID_USER_ID",
				);
			}
		}
	}

	// Resolved slot view used for the rest of the handler. For user_id slots,
	// discord_username is the canonical one; for free-text slots, the body's
	// value passes through. Carrying discord_id only when user_id is set keeps
	// the existing slot-claim path (NULL → match by username at OAuth) intact
	// for free-text rows.
	const resolvedSlots = newSlots.map((s) => {
		if (s.user_id) {
			const c = canonicalByUserId.get(s.user_id)!;
			return {
				division: s.division,
				swiss_seed: s.swiss_seed,
				discord_username: c.discord_username,
				discord_id: c.discord_id,
				user_id: s.user_id,
			};
		}
		return {
			division: s.division,
			swiss_seed: s.swiss_seed,
			discord_username: s.discord_username,
			discord_id: null as string | null,
			user_id: null as string | null,
		};
	});

	// Verify no duplicate discord_usernames within the tournament (existing
	// or in the same batch). Runs against resolved usernames so a user_id-
	// prelinked slot is correctly compared against its canonical handle.
	const existing = await loadSlots(env, tournamentId);
	const taken = new Set(
		existing
			.filter((s) => s.discord_username && s.phase === "swiss")
			.map((s) => s.discord_username as string),
	);
	const batchSet = new Set<string>();
	for (const s of resolvedSlots) {
		if (taken.has(s.discord_username)) {
			return errorResponse(
				`Discord username already used: ${s.discord_username}`,
				409,
				cors,
				"DUPLICATE_USERNAME",
			);
		}
		if (batchSet.has(s.discord_username)) {
			return errorResponse(
				`Duplicate within batch: ${s.discord_username}`,
				400,
				cors,
				"DUPLICATE_USERNAME",
			);
		}
		batchSet.add(s.discord_username);
	}

	// Determine swiss_seed for any slots that didn't specify one.
	const nextSeedByDiv: Record<Division, number> = {
		A: 1,
		B: 1,
	};
	for (const s of existing) {
		if (s.phase === "swiss" && s.division && s.swiss_seed !== null) {
			const div = s.division as Division;
			nextSeedByDiv[div] = Math.max(nextSeedByDiv[div], s.swiss_seed + 1);
		}
	}

	const statements: D1PreparedStatement[] = [];
	const created: { slot_id: string; division: Division; swiss_seed: number }[] =
		[];
	for (const s of resolvedSlots) {
		const seed = s.swiss_seed ?? nextSeedByDiv[s.division]++;
		const slotId = nanoid(21);
		statements.push(
			env.SHARE_DB.prepare(
				`INSERT INTO tournament_slots
				   (slot_id, tournament_id, phase, division, swiss_seed,
				    discord_username, discord_id, user_id)
				 VALUES (?, ?, 'swiss', ?, ?, ?, ?, ?)`,
			).bind(
				slotId,
				tournamentId,
				s.division,
				seed,
				s.discord_username,
				s.discord_id,
				s.user_id,
			),
		);
		created.push({ slot_id: slotId, division: s.division, swiss_seed: seed });
	}
	statements.push(
		env.SHARE_DB.prepare(
			"UPDATE tournaments SET updated_at = datetime('now') WHERE tournament_id = ?",
		).bind(tournamentId),
	);
	await env.SHARE_DB.batch(statements);
	await logTournamentAdminAction(
		env,
		a.userId,
		tournamentId,
		"slots_bulk_created",
		{
			count: created.length,
		},
	);
	return jsonResponse({ created }, 201, cors);
}

// ----------------------------------------------------------------------
// PATCH /v1/tournaments/:id/slots/:slot_id — edit slot (substitution)
// DELETE /v1/tournaments/:id/slots/:slot_id — delete slot
// ----------------------------------------------------------------------

export async function handlePatchSlot(
	tournamentId: string,
	slotId: string,
	request: Request,
	env: TournamentAdminEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const a = await authedTournament(tournamentId, request, env);
	if (!a.ok) return a.response;
	const { tournament } = a;
	const slot = await loadSlot(env, slotId);
	if (!slot || slot.tournament_id !== tournamentId) {
		return errorResponse("Slot not found", 404, cors, "SLOT_NOT_FOUND");
	}
	const body = await parseJsonBody(request, PatchSlotSchema, cors);
	if (!body.ok) return body.response;
	const patch = body.body;

	if (
		patch.division !== undefined &&
		tournament.status !== "setup" &&
		patch.division !== slot.division
	) {
		return errorResponse(
			"Cannot change division after the tournament has started",
			409,
			cors,
			"TOURNAMENT_LOCKED",
		);
	}

	// Resolve the new occupant. When user_id is supplied (a pick from the
	// admin's autocomplete), the slot links to that account immediately:
	// canonical discord_username + discord_id come from the users table and
	// user_id is pinned, so no OAuth-callback claim is needed. The body's
	// discord_username is ignored in this branch (the canonical handle wins),
	// mirroring handleBulkCreateSlots' pre-link path.
	let prelink: {
		user_id: string;
		discord_username: string;
		discord_id: string;
	} | null = null;
	if (patch.user_id !== undefined) {
		const u = await env.SHARE_DB.prepare(
			"SELECT discord_id, discord_username FROM users WHERE user_id = ?",
		)
			.bind(patch.user_id)
			.first<{ discord_id: string; discord_username: string | null }>();
		if (!u || !u.discord_username) {
			// No users row, or a legacy row with discord_username = NULL (hasn't
			// logged in since migration 0016) — can't pre-link. Admin should fall
			// back to free-text and let the user claim at next login.
			return errorResponse(
				`Unknown or unlinkable user_id: ${patch.user_id}`,
				400,
				cors,
				"INVALID_USER_ID",
			);
		}
		prelink = {
			user_id: patch.user_id,
			discord_username: u.discord_username,
			discord_id: u.discord_id,
		};
		// Don't link the same handle to two slots in the same phase. (A user
		// legitimately holds both a swiss and a championship slot, so scope the
		// check to the edited slot's phase rather than the whole tournament.)
		const others = await loadSlots(env, tournamentId);
		const collision = others.some(
			(s) =>
				s.slot_id !== slotId &&
				s.phase === slot.phase &&
				s.discord_username === prelink!.discord_username,
		);
		if (collision) {
			return errorResponse(
				`Discord username already used: ${prelink.discord_username}`,
				409,
				cors,
				"DUPLICATE_USERNAME",
			);
		}
	}

	// The effective post-resolution username (canonical when pre-linking).
	const effectiveUsername = prelink
		? prelink.discord_username
		: patch.discord_username;
	const occupantChanged =
		effectiveUsername !== undefined &&
		effectiveUsername !== slot.discord_username;

	// Build the UPDATE. user_id is never written from the raw patch — the
	// prelink / free-text branches own the identity columns.
	const fragments: string[] = [];
	const binds: unknown[] = [];
	if (patch.division !== undefined) {
		fragments.push("division = ?");
		binds.push(patch.division);
	}
	if (patch.swiss_seed !== undefined) {
		fragments.push("swiss_seed = ?");
		binds.push(patch.swiss_seed);
	}
	if (patch.signup_answer !== undefined) {
		// Normalize empty/whitespace to null, matching handleTournamentSignup
		// so a cleared answer reads as "unanswered" rather than "".
		const normalized =
			patch.signup_answer && patch.signup_answer.length > 0
				? patch.signup_answer
				: null;
		fragments.push("signup_answer = ?");
		binds.push(normalized);
	}
	if (patch.timezone !== undefined) {
		// No normalization step: TimeZoneSchema already rejects anything Intl
		// won't resolve and stores the canonical spelling, so the only two
		// values that reach here are a canonical id and null (clear).
		fragments.push("timezone = ?");
		binds.push(patch.timezone);
	}
	if (prelink) {
		fragments.push("discord_username = ?", "discord_id = ?", "user_id = ?");
		binds.push(prelink.discord_username, prelink.discord_id, prelink.user_id);
	} else {
		if (patch.discord_username !== undefined) {
			fragments.push("discord_username = ?");
			binds.push(patch.discord_username);
		}
		// Free-text occupant change clears the prior link so the new occupant
		// claims at next login (OAuth callback or /v1/auth/me).
		if (occupantChanged) {
			fragments.push("user_id = NULL", "discord_id = NULL");
		}
	}
	if (fragments.length === 0) {
		return jsonResponse({ slot }, 200, cors);
	}
	binds.push(slotId);
	await env.SHARE_DB.prepare(
		`UPDATE tournament_slots SET ${fragments.join(", ")} WHERE slot_id = ?`,
	)
		.bind(...binds)
		.run();

	if (occupantChanged) {
		// Audit substitution
		try {
			await env.EVENTS_DB.prepare(
				`INSERT INTO events (event_type, user_id, metadata)
				 VALUES ('tournament_slot_substituted', ?, ?)`,
			)
				.bind(
					a.userId,
					JSON.stringify({
						tournament_id: tournamentId,
						slot_id: slotId,
						old_username: slot.discord_username,
						new_username: effectiveUsername,
					}),
				)
				.run();
		} catch {
			// audit failures don't break the operation
		}
	}

	await bumpTournamentUpdatedAt(env, tournamentId);
	const updated = await loadSlot(env, slotId);
	await logTournamentAdminAction(env, a.userId, tournamentId, "slot_patched", {
		slot_id: slotId,
		username_changed: occupantChanged,
		prelinked: prelink !== null,
	});
	return jsonResponse({ slot: updated }, 200, cors);
}

export async function handleDeleteSlot(
	tournamentId: string,
	slotId: string,
	request: Request,
	env: TournamentAdminEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const a = await authedTournament(tournamentId, request, env);
	if (!a.ok) return a.response;
	const { tournament } = a;
	if (tournament.status !== "setup") {
		return errorResponse(
			"Slots can only be deleted in 'setup' status",
			409,
			cors,
			"INVALID_PHASE",
		);
	}
	const result = await env.SHARE_DB.prepare(
		"DELETE FROM tournament_slots WHERE slot_id = ? AND tournament_id = ?",
	)
		.bind(slotId, tournamentId)
		.run();
	if ((result.meta?.changes ?? 0) === 0) {
		return errorResponse("Slot not found", 404, cors, "SLOT_NOT_FOUND");
	}
	await bumpTournamentUpdatedAt(env, tournamentId);
	await logTournamentAdminAction(env, a.userId, tournamentId, "slot_deleted", {
		slot_id: slotId,
	});
	return new Response(null, { status: 204, headers: cors });
}

// ----------------------------------------------------------------------
// POST   /v1/tournaments/:id/slots/:slot_id/withdraw — withdraw a player
// DELETE /v1/tournaments/:id/slots/:slot_id/withdraw — reinstate a player
//
// Admin-initiated mid-tournament drop. Setting withdrawn_at excludes the slot
// from all *future* pairing (the pure engine skips withdrawn slots) and from
// championship qualifiers, while already-played matches stand. The slot's one
// in-flight pending match (if any) is forfeited to the opponent and routed
// through the normal advance path, so the round can close and the next round
// generates without the withdrawn player. If both slots in that match are
// withdrawn the forfeit lands on one side and is inert (both are excluded
// downstream). Deliberately admin-only — players can't drop themselves once a
// tournament has started, which avoids accidental self-withdrawals. During
// 'setup' a slot is hard-deleted (handleDeleteSlot) rather than withdrawn.
// ----------------------------------------------------------------------

export async function handleWithdrawSlot(
	tournamentId: string,
	slotId: string,
	request: Request,
	env: TournamentAdminEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const a = await authedTournament(tournamentId, request, env);
	if (!a.ok) return a.response;
	const { tournament } = a;
	if (tournament.status !== "swiss" && tournament.status !== "championship") {
		return errorResponse(
			tournament.status === "setup"
				? "Delete the slot during setup; withdraw applies after the tournament has started"
				: "Tournament is complete",
			409,
			cors,
			"INVALID_PHASE",
		);
	}
	const slot = await loadSlotInTournament(env, slotId, tournamentId);
	if (!slot) {
		return errorResponse("Slot not found", 404, cors, "SLOT_NOT_FOUND");
	}
	if (slot.withdrawn_at != null) {
		// Idempotent: already withdrawn, nothing left to forfeit.
		return jsonResponse({ slot }, 200, cors);
	}

	await env.SHARE_DB.prepare(
		"UPDATE tournament_slots SET withdrawn_at = datetime('now') WHERE slot_id = ?",
	)
		.bind(slotId)
		.run();

	const forfeitedMatchIds = await forfeitPendingMatchesForSlot(
		env,
		tournamentId,
		slotId,
	);

	await bumpTournamentUpdatedAt(env, tournamentId);
	await logTournamentAdminAction(
		env,
		a.userId,
		tournamentId,
		"slot_withdrawn",
		{
			slot_id: slotId,
			division: slot.division,
			forfeited_match_ids: forfeitedMatchIds,
		},
	);
	const updated = await loadSlotInTournament(env, slotId, tournamentId);
	return jsonResponse({ slot: updated }, 200, cors);
}

export async function handleReinstateSlot(
	tournamentId: string,
	slotId: string,
	request: Request,
	env: TournamentAdminEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const a = await authedTournament(tournamentId, request, env);
	if (!a.ok) return a.response;
	const slot = await loadSlotInTournament(env, slotId, tournamentId);
	if (!slot) {
		return errorResponse("Slot not found", 404, cors, "SLOT_NOT_FOUND");
	}
	if (slot.withdrawn_at == null) {
		// Idempotent: not withdrawn.
		return jsonResponse({ slot }, 200, cors);
	}
	// Clear the flag. Takes effect from the NEXT round generated: a round
	// already paired without this slot is not retroactively repaired, and the
	// auto-forfeit applied on withdrawal is not undone (an admin can retro-edit
	// that match if the player returns to an in-progress round).
	await env.SHARE_DB.prepare(
		"UPDATE tournament_slots SET withdrawn_at = NULL WHERE slot_id = ?",
	)
		.bind(slotId)
		.run();
	await bumpTournamentUpdatedAt(env, tournamentId);
	await logTournamentAdminAction(
		env,
		a.userId,
		tournamentId,
		"slot_reinstated",
		{
			slot_id: slotId,
			division: slot.division,
		},
	);
	const updated = await loadSlotInTournament(env, slotId, tournamentId);
	return jsonResponse({ slot: updated }, 200, cors);
}

// Forfeit every pending match the slot is currently in, awarding the win to
// the opponent, and route each through maybeAdvanceAfterMatchReport. In
// Swiss the round closes and the next round generates (now excluding the
// withdrawn slot). In the championship the match the forfeit decides is
// created once its other feeder is decided.
// Normally there is at most one such match (the current in_progress round);
// the set is handled defensively. Mirrors handleRetroEditMatch's forward
// transition: snapshot both occupants so the forfeited card keeps correct
// names. Returns the forfeited match IDs for the audit log.
async function forfeitPendingMatchesForSlot(
	env: TournamentAdminEnv,
	tournamentId: string,
	slotId: string,
): Promise<string[]> {
	const res = await env.SHARE_DB.prepare(
		`SELECT m.* FROM tournament_matches m
		 JOIN tournament_rounds r ON r.round_id = m.round_id
		 WHERE r.tournament_id = ?
		   AND m.status = 'pending'
		   AND (m.slot_a_id = ? OR m.slot_b_id = ?)`,
	)
		.bind(tournamentId, slotId, slotId)
		.all<MatchRow>();
	const pending = res.results ?? [];
	const forfeitedIds: string[] = [];
	for (const m of pending) {
		// A pending match always has two real slots (byes are status='bye'),
		// so the opponent is non-null. The forfeit is inert if the opponent is
		// itself withdrawn — both are excluded from pairing and qualifiers.
		const opponentId = m.slot_a_id === slotId ? m.slot_b_id : m.slot_a_id;
		if (opponentId === null) continue;
		const slotA = await loadSlot(env, m.slot_a_id);
		const slotB = m.slot_b_id ? await loadSlot(env, m.slot_b_id) : null;
		await env.SHARE_DB.prepare(
			`UPDATE tournament_matches
			   SET status = 'forfeit', winner_slot_id = ?,
			       slot_a_username = ?, slot_a_user_id = ?,
			       slot_b_username = ?, slot_b_user_id = ?
			 WHERE match_id = ?`,
		)
			.bind(
				opponentId,
				slotA?.discord_username ?? null,
				slotA?.user_id ?? null,
				slotB?.discord_username ?? null,
				slotB?.user_id ?? null,
				m.match_id,
			)
			.run();
		forfeitedIds.push(m.match_id);
		await maybeAdvanceAfterMatchReport(env, m.match_id);
	}
	return forfeitedIds;
}

// ----------------------------------------------------------------------
// POST /v1/tournaments/:id/slots/reorder — reseed swiss-phase slots
//
// Admin reorders the seed list (drag-and-drop in the setup UI). Body carries
// the desired display order for both divisions; the server renumbers
// swiss_seed = 1..N within each and updates division for any slot that moved
// across. Setup-only — once round 1 has paired against the old seeds,
// reseeding would desync match history from the visible order.
// ----------------------------------------------------------------------

// POST /v1/tournaments/:id/slots/swap — swap the OCCUPANTS of two slots.
//
// Matches pair slots, not people, and pairings are immutable once a round is
// generated — but the occupant of a seat is not. Swapping two occupants
// re-pairs the PEOPLE without touching any match: every pending match either
// seat is in simply reads with the other player in it. The classic use is a
// blocked round-1 match (illness, no-show): swap the blocked player with a
// same-division player from another pending match so a playable pairing can
// proceed now.
//
// Identity travels; the seat stays. discord_username / discord_id / user_id /
// signup_answer / timezone / claim_banner_dismissed_at swap; seeds, division,
// and match history remain with the seat. That is exactly why the guard below exists:
// once either seat has a DECIDED match (complete, forfeit, or a bye — a bye is
// +1 win), swapping occupants would silently hand one player's record to the
// other, so the swap refuses. While everything is pending there is no record to
// misattribute and the swap is safe.
//
// A championship seat's map history is more than its own matches. From the
// moment the seat exists, map draws count the Swiss maps of the seat it was
// seeded from (source_slot_id, see withSwissMapHistory). Swapping two
// championship occupants leaves those maps with the seats, so each player takes
// on the other seat's Swiss maps, as a substitute does.
export async function handleSwapSlots(
	tournamentId: string,
	request: Request,
	env: TournamentAdminEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const a = await authedTournament(tournamentId, request, env);
	if (!a.ok) return a.response;
	const { tournament } = a;

	const body = await parseJsonBody(request, SwapSlotsSchema, cors);
	if (!body.ok) return body.response;
	const { slot_a_id, slot_b_id } = body.body;
	if (slot_a_id === slot_b_id) {
		return errorResponse(
			"Cannot swap a slot with itself",
			400,
			cors,
			"SAME_SLOT",
		);
	}

	const slotA = await loadSlot(env, slot_a_id);
	const slotB = await loadSlot(env, slot_b_id);
	if (
		!slotA ||
		!slotB ||
		slotA.tournament_id !== tournamentId ||
		slotB.tournament_id !== tournamentId
	) {
		return errorResponse("Slot not found", 404, cors, "SLOT_NOT_FOUND");
	}
	if (slotA.phase !== slotB.phase) {
		return errorResponse(
			"Slots must be in the same phase",
			409,
			cors,
			"PHASE_MISMATCH",
		);
	}
	// A withdrawn seat's forfeits belong to the player who withdrew; swapping
	// someone else in would misattribute them (and resurrect the seat).
	if (slotA.withdrawn_at !== null || slotB.withdrawn_at !== null) {
		return errorResponse(
			"Cannot swap a withdrawn slot",
			409,
			cors,
			"SLOT_WITHDRAWN",
		);
	}
	// Divisions are pairing pools: moving people across them mid-tournament
	// would change who can meet whom. Same lock as handlePatchSlot's division
	// edit — free during setup, frozen after start.
	if (tournament.status !== "setup" && slotA.division !== slotB.division) {
		return errorResponse(
			"Cannot swap across divisions after the tournament has started",
			409,
			cors,
			"TOURNAMENT_LOCKED",
		);
	}
	// The core safety rule: neither seat may have a decided match. status
	// covers complete/forfeit AND byes (a bye is a +1-win result the seat
	// already banked).
	const decided = await env.SHARE_DB.prepare(
		`SELECT COUNT(*) AS n FROM tournament_matches
		 WHERE (slot_a_id IN (?1, ?2) OR slot_b_id IN (?1, ?2))
		   AND status != 'pending'`,
	)
		.bind(slot_a_id, slot_b_id)
		.first<{ n: number }>();
	if ((decided?.n ?? 0) > 0) {
		return errorResponse(
			"Cannot swap: a slot already has a decided match (results would be reattributed)",
			409,
			cors,
			"SLOT_HAS_RESULTS",
		);
	}

	// Swap the identity columns in one atomic batch; everything else stays
	// with the seat.
	const identity = (s: typeof slotA) =>
		[
			s.discord_username,
			s.discord_id,
			s.user_id,
			s.signup_answer,
			s.timezone,
			s.claim_banner_dismissed_at,
		] as const;
	const setSql = `UPDATE tournament_slots
		 SET discord_username = ?, discord_id = ?, user_id = ?,
		     signup_answer = ?, timezone = ?, claim_banner_dismissed_at = ?
		 WHERE slot_id = ?`;
	await env.SHARE_DB.batch([
		env.SHARE_DB.prepare(setSql).bind(...identity(slotB), slot_a_id),
		env.SHARE_DB.prepare(setSql).bind(...identity(slotA), slot_b_id),
	]);
	await bumpTournamentUpdatedAt(env, tournamentId);
	await logTournamentAdminAction(env, a.userId, tournamentId, "slots_swapped", {
		slot_a_id,
		slot_b_id,
	});

	const updatedA = await loadSlot(env, slot_a_id);
	const updatedB = await loadSlot(env, slot_b_id);
	return jsonResponse({ slots: [updatedA, updatedB] }, 200, cors);
}

export async function handleReorderSlots(
	tournamentId: string,
	request: Request,
	env: TournamentAdminEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const a = await authedTournament(tournamentId, request, env);
	if (!a.ok) return a.response;
	const { tournament } = a;
	if (tournament.status !== "setup") {
		return errorResponse(
			"Slots can only be reordered in 'setup' status",
			409,
			cors,
			"INVALID_PHASE",
		);
	}
	const body = await parseJsonBody(request, ReorderSlotsSchema, cors);
	if (!body.ok) return body.response;
	const { divisions } = body.body;

	const swissSlots = (await loadSlots(env, tournamentId)).filter(
		(s) => s.phase === "swiss",
	);
	const requested = [...divisions.A, ...divisions.B];
	const requestedSet = new Set(requested);
	if (requestedSet.size !== requested.length) {
		return errorResponse(
			"Duplicate slot_id in reorder payload",
			400,
			cors,
			"DUPLICATE_SLOT",
		);
	}
	const existingIds = new Set(swissSlots.map((s) => s.slot_id));
	if (
		requestedSet.size !== existingIds.size ||
		[...requestedSet].some((id) => !existingIds.has(id))
	) {
		return errorResponse(
			"Reorder payload must include every swiss-phase slot exactly once",
			400,
			cors,
			"INCOMPLETE_REORDER",
		);
	}

	// Two-phase rewrite: shift all current swiss_seeds to negative first, so
	// the per-slot UPDATEs that follow can assign 1..N without tripping the
	// UNIQUE (tournament_id, phase, division, swiss_seed) constraint
	// mid-batch. The unique index allows negatives, and no other code path
	// reads negative seeds — they're only visible inside this batch.
	const statements: D1PreparedStatement[] = [
		env.SHARE_DB.prepare(
			`UPDATE tournament_slots
			 SET swiss_seed = -swiss_seed
			 WHERE tournament_id = ? AND phase = 'swiss' AND swiss_seed IS NOT NULL`,
		).bind(tournamentId),
	];
	for (const division of ["A", "B"] as const) {
		divisions[division].forEach((slotId, index) => {
			statements.push(
				env.SHARE_DB.prepare(
					`UPDATE tournament_slots
					 SET division = ?, swiss_seed = ?
					 WHERE slot_id = ? AND tournament_id = ?`,
				).bind(division, index + 1, slotId, tournamentId),
			);
		});
	}
	statements.push(
		env.SHARE_DB.prepare(
			"UPDATE tournaments SET updated_at = datetime('now') WHERE tournament_id = ?",
		).bind(tournamentId),
	);
	await env.SHARE_DB.batch(statements);

	await logTournamentAdminAction(
		env,
		a.userId,
		tournamentId,
		"slots_reordered",
		{
			count: requested.length,
			division_a: divisions.A.length,
			division_b: divisions.B.length,
		},
	);
	const updated = await loadSlots(env, tournamentId);
	return jsonResponse(
		{ slots: updated.filter((s) => s.phase === "swiss").map(slotRowToRef) },
		200,
		cors,
	);
}

// ----------------------------------------------------------------------
// POST /v1/tournaments/:id/start
//
// One-shot: setup → swiss + generate Round 1 for both divisions. Replaces
// the old start-swiss / generate-round / start-round trio. After this,
// rounds advance automatically as matches report (see
// maybeAdvanceAfterMatchReport).
// ----------------------------------------------------------------------

export async function handleStartTournament(
	tournamentId: string,
	request: Request,
	env: TournamentAdminEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const a = await authedTournament(tournamentId, request, env);
	if (!a.ok) return a.response;
	const { tournament } = a;
	if (tournament.status !== "setup") {
		return errorResponse(
			"Tournament has already started",
			409,
			cors,
			"INVALID_PHASE",
		);
	}
	const slots = await loadSlots(env, tournamentId);
	const swissSlots = slots.filter((s) => s.phase === "swiss");
	if (swissSlots.length === 0) {
		return errorResponse("No slots in tournament", 409, cors, "NO_SLOTS");
	}
	const divA = swissSlots.filter((s) => s.division === "A").length;
	const divB = swissSlots.filter((s) => s.division === "B").length;
	if (divA === 0 || divB === 0) {
		return errorResponse(
			"Both divisions must have at least one slot",
			409,
			cors,
			"DIVISION_EMPTY",
		);
	}
	const mapsResult = parseMapPoolOrError(tournament, cors);
	if (!mapsResult.ok) return mapsResult.response;
	const mapPool = mapsResult.pool;
	// Empty is legal during status='setup' (create no longer requires the
	// field) but match generation needs at least one map. Block the
	// transition with a clear error rather than letting assignMap throw
	// "map pool must be non-empty" as an opaque 500.
	if (mapPool.length === 0) {
		return errorResponse(
			"Configure at least one map script before starting the tournament",
			409,
			cors,
			"MAP_CONFIG_EMPTY",
		);
	}

	const statements: D1PreparedStatement[] = [
		env.SHARE_DB.prepare(
			// Also clear signups_open on the transition. Self-signup is only
			// meaningful in setup, so we don't want the flag stuck "on" once
			// pairings exist — both the API (handleTournamentSignup checks
			// status='setup') and the UI key off this transition.
			`UPDATE tournaments SET status = 'swiss',
			        signups_open = 0,
			        updated_at = datetime('now')
			 WHERE tournament_id = ?`,
		).bind(tournamentId),
	];
	const summaries: { division: Division; round_id: string; matches: number }[] =
		[];
	const slotIdentityById = new Map(
		swissSlots.map((s) => [
			s.slot_id,
			{ discord_username: s.discord_username, user_id: s.user_id },
		]),
	);
	for (const division of ["A", "B"] as const) {
		const divSlots = swissSlots
			.filter((s) => s.division === division)
			.map(slotRowToRef);
		const built = buildSwissRoundStatements(
			env,
			tournament,
			division,
			1,
			divSlots,
			[],
			mapPool,
			slotIdentityById,
		);
		statements.push(...built.statements);
		summaries.push({
			division,
			round_id: built.roundId,
			matches: built.matchCount,
		});
	}
	await env.SHARE_DB.batch(statements);
	const updated = await loadTournamentById(env, tournamentId);
	await logTournamentAdminAction(
		env,
		a.userId,
		tournamentId,
		"tournament_started",
		{
			rounds: summaries,
		},
	);
	return jsonResponse({ tournament: updated, rounds: summaries }, 201, cors);
}

// ----------------------------------------------------------------------
// PATCH /v1/tournaments/:id/matches/:match_id/map — change the map for a
// pending or bye match. Slot identity is deliberately not patchable here;
// see PatchMatchMapSchema in cloud/src/schemas/tournament.ts for the
// rationale.
// ----------------------------------------------------------------------

export async function handlePatchMatchMap(
	tournamentId: string,
	matchId: string,
	request: Request,
	env: TournamentAdminEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const a = await authedTournament(tournamentId, request, env);
	if (!a.ok) return a.response;
	const scoped = await loadMatchInTournament(env, matchId, tournamentId);
	if (!scoped) {
		return errorResponse("Match not found", 404, cors, "MATCH_NOT_FOUND");
	}
	const { match } = scoped;
	if (match.status !== "pending" && match.status !== "bye") {
		return errorResponse(
			"Can only edit map on a pending match",
			409,
			cors,
			"MATCH_NOT_PENDING",
		);
	}
	const body = await parseJsonBody(request, PatchMatchMapSchema, cors);
	if (!body.ok) return body.response;
	const patch = body.body;
	if (patch.map_pool_id === undefined) {
		return jsonResponse({ match }, 200, cors);
	}
	// Resolve the chosen instance from the tournament's pool and denormalize
	// its script onto the match alongside the instance id.
	const poolResult = parseMapPoolOrError(a.tournament, cors);
	if (!poolResult.ok) return poolResult.response;
	const entry = poolResult.pool.find((e) => e.id === patch.map_pool_id);
	if (!entry) {
		return errorResponse(
			"map_pool_id is not in this tournament's map pool",
			400,
			cors,
			"MAP_NOT_IN_POOL",
		);
	}
	if (!(await writeMatchMap(env, matchId, entry, ["pending", "bye"]))) {
		return errorResponse(
			"Can only edit map on a pending match",
			409,
			cors,
			"MATCH_NOT_PENDING",
		);
	}
	await bumpTournamentUpdatedAt(env, tournamentId);
	const updated = await loadMatch(env, matchId);
	await logTournamentAdminAction(
		env,
		a.userId,
		tournamentId,
		"match_map_patched",
		{
			match_id: matchId,
			from_map_pool_id: match.map_pool_id,
			to_map_pool_id: entry.id,
		},
	);
	return jsonResponse({ match: updated }, 200, cors);
}

// ----------------------------------------------------------------------
// POST /v1/tournaments/:id/matches/:match_id/map/redraw — draw another map
// for a pending match, by the same rules as round generation
// ----------------------------------------------------------------------
//
// The use case is a map script with a game bug: the admin wants "another valid
// map for this match", not a pick from the whole pool. The engine is assignMap
// over the pool minus the current script, so the script always changes. The
// history is every other match in the tournament. A championship draw re-keys
// it with withSwissMapHistory, as round generation does, so each seat's Swiss
// maps count. The switch reads the match's own round, not the tournament
// status: a retro-edit back to pending leaves a Swiss round complete, so a
// Swiss match can still be pending after the bracket starts, and re-keying
// would move its seats' Swiss maps onto their championship slots.
//
// The rng is not seeded as a match's first draw is, so a second redraw can
// answer differently while a script neither player has played remains. Once
// none does, assignMap's fallback is deterministic.
export async function handleRedrawMatchMap(
	tournamentId: string,
	matchId: string,
	request: Request,
	env: TournamentAdminEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const a = await authedTournament(tournamentId, request, env);
	if (!a.ok) return a.response;
	const scoped = await loadMatchInTournament(env, matchId, tournamentId);
	if (!scoped) {
		return errorResponse("Match not found", 404, cors, "MATCH_NOT_FOUND");
	}
	const { match, round } = scoped;
	// A bye is refused here too, with the code the schedule handler uses for
	// one. The null check refuses a pending match with no opponent, which a
	// retro edit can leave behind (a bye set back to pending, for one).
	if (match.status !== "pending" || match.slot_b_id === null) {
		return errorResponse(
			"Can only redraw the map of a pending match",
			409,
			cors,
			"MATCH_NOT_PENDING",
		);
	}
	const poolResult = parseMapPoolOrError(a.tournament, cors);
	if (!poolResult.ok) return poolResult.response;
	const pool = poolResult.pool.filter((e) => e.script !== match.map_script);
	if (pool.length === 0) {
		return errorResponse(
			"The map pool has no map script other than the current one",
			409,
			cors,
			"NO_ALTERNATIVE_MAP",
		);
	}

	const matches = await loadMatches(env, tournamentId);
	const refs = (
		await matchRefsForTournament(env, tournamentId, matches)
	).filter((m) => m.match_id !== matchId);
	const history =
		round.phase === "championship"
			? withSwissMapHistory(
					refs,
					indexChampionshipSlotsBySwissSlot(await loadSlots(env, tournamentId)),
				)
			: refs;
	const entry = assignMap(
		match.slot_a_id,
		match.slot_b_id,
		pool,
		history,
		createRng(nanoid(21)),
		scriptsUsedInRound(matches, match.round_id, matchId),
	);
	if (!(await writeMatchMap(env, matchId, entry, ["pending"]))) {
		return errorResponse(
			"Can only redraw the map of a pending match",
			409,
			cors,
			"MATCH_NOT_PENDING",
		);
	}
	await bumpTournamentUpdatedAt(env, tournamentId);
	const updated = await loadMatch(env, matchId);
	await logTournamentAdminAction(
		env,
		a.userId,
		tournamentId,
		"match_map_redrawn",
		{
			match_id: matchId,
			from_map_pool_id: match.map_pool_id,
			to_map_pool_id: entry.id,
		},
	);
	return jsonResponse({ match: updated }, 200, cors);
}

// ----------------------------------------------------------------------
// POST /v1/tournaments/:id/rounds/:round_id/matches — add a match to an
// open Swiss round (a late pairing)
// ----------------------------------------------------------------------
//
// Completes the substitution workflow (withdraw -> PATCH slot -> reinstate):
// a slot reinstated after its division's current round was already paired
// sits idle until the next round generates, a full round behind the field.
// This lets an admin pair two such slots into the still-open round as a
// catch-up game — the "make-up game" the slot-swap rejection note in
// schemas/tournament.ts (PatchMatchMapSchema) says a displaced slot must
// not be left without.
//
// Swiss only: the championship bracket's structure is derived from prior
// results, never hand-edited (tournament.status === 'swiss' also means no
// championship rounds exist yet, so no phase check on the round is needed).
// The map is auto-assigned by the same engine as round generation (fresh-
// map rule, round spread, deterministic seed), the match takes the round's next
// match_index and the tournament's next match_number, and reporting flows
// through the normal advance path — the round simply won't auto-close
// until this match is reported too.
export async function handleAddRoundMatch(
	tournamentId: string,
	roundId: string,
	request: Request,
	env: TournamentAdminEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const a = await authedTournament(tournamentId, request, env);
	if (!a.ok) return a.response;
	const { tournament } = a;
	if (tournament.status !== "swiss") {
		return errorResponse(
			"Matches can only be added during the Swiss phase",
			409,
			cors,
			"TOURNAMENT_LOCKED",
		);
	}
	const round = await loadRound(env, roundId);
	if (!round || round.tournament_id !== tournamentId) {
		return errorResponse("Round not found", 404, cors, "ROUND_NOT_FOUND");
	}
	if (round.status !== "in_progress") {
		return errorResponse(
			"Round is already complete",
			409,
			cors,
			"ROUND_CLOSED",
		);
	}
	const body = await parseJsonBody(request, AddRoundMatchSchema, cors);
	if (!body.ok) return body.response;
	const { slot_a_id, slot_b_id } = body.body;
	if (slot_a_id === slot_b_id) {
		return errorResponse(
			"Cannot pair a slot against itself",
			400,
			cors,
			"SAME_SLOT",
		);
	}

	const matches = await loadMatches(env, tournamentId);
	const matchRefs = await matchRefsForTournament(env, tournamentId, matches);
	const config = tournamentConfig(tournament);
	for (const slotId of [slot_a_id, slot_b_id]) {
		const slot = await loadSlotInTournament(env, slotId, tournamentId);
		if (!slot) {
			return errorResponse("Slot not found", 404, cors, "SLOT_NOT_FOUND");
		}
		if (slot.division !== round.division) {
			return errorResponse(
				"Slot is not in this round's division",
				409,
				cors,
				"WRONG_DIVISION",
			);
		}
		if (slot.withdrawn_at != null) {
			return errorResponse(
				"Cannot pair a withdrawn slot",
				409,
				cors,
				"SLOT_WITHDRAWN",
			);
		}
		// Advanced/eliminated slots are done playing Swiss — same "active"
		// definition the pairing engine uses.
		if (computeRecord(slotId, matchRefs, config).status !== "active") {
			return errorResponse(
				"Slot has already finished Swiss (advanced or eliminated)",
				409,
				cors,
				"SLOT_INACTIVE",
			);
		}
		// One match per slot per round, byes included — the invariant the
		// whole bracket UI leans on.
		const inRound = matches.some(
			(m) =>
				m.round_id === roundId &&
				(m.slot_a_id === slotId || m.slot_b_id === slotId),
		);
		if (inRound) {
			return errorResponse(
				"Slot already has a match in this round",
				409,
				cors,
				"ALREADY_PAIRED",
			);
		}
	}

	const poolResult = parseMapPoolOrError(tournament, cors);
	if (!poolResult.ok) return poolResult.response;
	// Same assignment engine as round generation, with the round's matches as
	// the spread preference's used scripts. The seed includes the slot ids so a
	// second added match in the same round draws independently.
	const seed = `${tournamentId}|swiss|${round.division}|r${round.round_number}|added|${slot_a_id}|${slot_b_id}`;
	const assigned = assignMap(
		slot_a_id,
		slot_b_id,
		poolResult.pool,
		matchRefs,
		createRng(seed),
		scriptsUsedInRound(matches, roundId),
	);

	const matchId = nanoid(21);
	// Column set mirrors buildSwissRoundStatements' pending-match INSERT:
	// pick order defaults to slot_b (the player listed second chooses nation
	// pick order or turn order), occupant snapshots stay NULL while pending
	// and resolve live.
	//
	// Guarded write, not a plain INSERT: between the checks above and this
	// statement, a concurrent report can close the round (generating the
	// next one — which would then pair these very slots), a concurrent add
	// can pair one of the slots, or a concurrent withdraw can retire one.
	// The WHERE re-checks those three at insert time; meta.changes === 0
	// means we lost that race (same idiom as the claim-slot INSERT in
	// player.ts). Withdrawal is the one that would otherwise strand state:
	// withdraw forfeits the slot's pending matches as it goes, so a match
	// inserted just after that sweep is a pending match nobody will ever
	// sweep, blocking the round with no way to close it but a fabricated
	// result. SLOT_INACTIVE has no SQL form (it's computed from match
	// history by computeRecord) and division can't change mid-swiss
	// (cross-division moves lock at start), so those two stay TS-only
	// above. A narrower window survives inside maybeAdvanceAfterMatchReport,
	// which reads its pending set and then batches close + next-round
	// generation — an INSERT landing there leaves this match pending in a
	// complete round: recoverable (it still reports normally), it just
	// doesn't feed the next round's pairing.
	//
	// Numbered parameters throughout, so nextMatchNumberSql is handed its
	// index explicitly (?7, the tournament id) rather than inheriting one
	// from parse order. Pick order reuses ?4 (slot_b: the player listed
	// second chooses nation pick order or turn order), and the guards reuse
	// ?2–?4.
	const write = await env.SHARE_DB.prepare(
		`INSERT INTO tournament_matches
		   (match_id, round_id, slot_a_id, slot_b_id, map_pool_id, map_script,
		    pick_order_winner_slot_id, status, winner_slot_id, match_index,
		    match_number)
		 SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?4, 'pending', NULL,
		        (SELECT COALESCE(MAX(m3.match_index), 0) + 1
		         FROM tournament_matches m3 WHERE m3.round_id = ?2),
		        ${nextMatchNumberSql("?7")}
		 WHERE EXISTS (SELECT 1 FROM tournament_rounds r3
		               WHERE r3.round_id = ?2 AND r3.status = 'in_progress')
		   AND NOT EXISTS (SELECT 1 FROM tournament_matches m4
		                   WHERE m4.round_id = ?2
		                     AND (m4.slot_a_id IN (?3, ?4) OR m4.slot_b_id IN (?3, ?4)))
		   AND NOT EXISTS (SELECT 1 FROM tournament_slots s3
		                   WHERE s3.slot_id IN (?3, ?4)
		                     AND s3.withdrawn_at IS NOT NULL)`,
	)
		.bind(
			matchId,
			roundId,
			slot_a_id,
			slot_b_id,
			assigned.id,
			assigned.script,
			tournamentId,
		)
		.run();
	if ((write.meta?.changes ?? 0) === 0) {
		// Rare: distinguish which invariant broke for an accurate code. Same
		// order as the WHERE, so a lost race never reports the wrong reason.
		const nowRound = await loadRound(env, roundId);
		if (nowRound?.status !== "in_progress") {
			return errorResponse(
				"Round closed while the request was in flight",
				409,
				cors,
				"ROUND_CLOSED",
			);
		}
		for (const slotId of [slot_a_id, slot_b_id]) {
			const nowSlot = await loadSlotInTournament(env, slotId, tournamentId);
			if (nowSlot?.withdrawn_at != null) {
				return errorResponse(
					"Cannot pair a withdrawn slot",
					409,
					cors,
					"SLOT_WITHDRAWN",
				);
			}
		}
		return errorResponse(
			"Slot already has a match in this round",
			409,
			cors,
			"ALREADY_PAIRED",
		);
	}
	await bumpTournamentUpdatedAt(env, tournamentId);
	await logTournamentAdminAction(env, a.userId, tournamentId, "match_added", {
		match_id: matchId,
		round_id: roundId,
		division: round.division,
		slot_a_id,
		slot_b_id,
		map_pool_id: assigned.id,
	});
	const match = await loadMatch(env, matchId);
	return jsonResponse({ match }, 201, cors);
}

// ----------------------------------------------------------------------
// PATCH /v1/tournaments/:id/matches/:match_id/schedule — replace the match's
// scheduled parts (migration 0029): each part carries its own time, caster, and
// stream links. Replace-all over the full parts list. Admin OR participant (see
// authedMatchScheduler).
// ----------------------------------------------------------------------

// Like authedTournament, but widened for the schedule endpoint: a match
// participant may use it in addition to a tournament admin. Loads + scopes the
// match to the URL's tournament (404 hides existence cross-tournament) before
// the authz branch, then authorizes the caller as admin OR owner of either
// slot, and enforces the per-user schedule rate limit. Anonymous callers get
// 401, matching authedTournament.
async function authedMatchScheduler(
	tournamentId: string,
	matchId: string,
	request: Request,
	env: TournamentAdminEnv,
): Promise<
	| { ok: true; match: MatchRow; userId: string; isAdmin: boolean }
	| { ok: false; response: Response }
> {
	const cors = cloudCorsHeaders(env, request);
	const session = await sessionFromRequest(env, request);
	if (!session) {
		return {
			ok: false,
			response: errorResponse(
				"Authentication required",
				401,
				cors,
				"UNAUTHORIZED",
			),
		};
	}

	const scoped = await loadMatchInTournament(env, matchId, tournamentId);
	if (!scoped) {
		return {
			ok: false,
			response: errorResponse("Match not found", 404, cors, "MATCH_NOT_FOUND"),
		};
	}
	const { match } = scoped;

	// Admin OR participant. Try admin first (reuses requireTournamentAdmin);
	// on its 403 fall back to the shared participation test.
	let authorized = false;
	let isAdmin = false;
	try {
		await requireTournamentAdmin(env, session.data, tournamentId);
		authorized = true;
		isAdmin = true;
	} catch (e) {
		if (!(e instanceof AuthzError)) throw e;
		authorized = await isMatchParticipant(env, match, session.data.user_id);
	}
	if (!authorized) {
		return {
			ok: false,
			response: errorResponse(
				"You must be a tournament admin or a participant in this match to schedule it",
				403,
				cors,
				"NOT_MATCH_PARTICIPANT",
			),
		};
	}

	// Per-user schedule budget (admins and participants alike).
	const scheduleEventCount = await countEventsSince(
		env.EVENTS_DB,
		"tournament_schedule",
		"user_id",
		session.data.user_id,
	);
	if (scheduleEventCount >= TOURNAMENT_SCHEDULE_ACTIONS_PER_HOUR) {
		return {
			ok: false,
			response: errorResponse(
				"Tournament schedule rate limit exceeded",
				429,
				cors,
				"RATE_LIMIT_TOURNAMENT_SCHEDULE",
			),
		};
	}

	return { ok: true, match, userId: session.data.user_id, isAdmin };
}

export async function handlePatchMatchSchedule(
	tournamentId: string,
	matchId: string,
	request: Request,
	env: TournamentAdminEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const a = await authedMatchScheduler(tournamentId, matchId, request, env);
	if (!a.ok) return a.response;
	const { match, isAdmin } = a;

	// Byes are auto-resolved and never played, so there's nothing to schedule or
	// attach streams to. Every other status is editable: pending to coordinate the
	// upcoming game, complete/forfeit to attach streams and casters after the fact.
	if (match.status === "bye") {
		return errorResponse(
			"Can't schedule a bye match",
			409,
			cors,
			"MATCH_NOT_PENDING",
		);
	}
	// Decided matches are an archive (streams, caster credits): editing them is
	// admin-only. A participant could otherwise wipe every stream on a match they
	// just lost — replace-all has no notion of an additive-only edit.
	if (match.status !== "pending" && !isAdmin) {
		return errorResponse(
			"Only a tournament admin can edit a decided match's schedule",
			403,
			cors,
			"NOT_TOURNAMENT_ADMIN",
		);
	}

	const body = await parseJsonBody(request, PatchMatchPartsSchema, cors);
	if (!body.ok) return body.response;
	const patch = body.body;

	// Resolve every linked caster across all parts in one batch: a non-null
	// user_id must reference a linkable user, and we snapshot that user's
	// canonical username into name (ignoring any client-sent name), mirroring
	// handlePatchSlot's prelink branch. Free-text casters keep their name.
	const casterIds = [
		...new Set(
			patch.parts
				.flatMap((p) => p.casters)
				.map((c) => c.user_id)
				.filter((id): id is string => id !== null),
		),
	];
	const canonicalByUserId = new Map<string, string>();
	if (casterIds.length > 0) {
		const placeholders = casterIds.map(() => "?").join(",");
		const res = await env.SHARE_DB.prepare(
			`SELECT user_id, discord_username FROM users WHERE user_id IN (${placeholders})`,
		)
			.bind(...casterIds)
			.all<{ user_id: string; discord_username: string | null }>();
		for (const row of res.results ?? []) {
			if (row.discord_username)
				canonicalByUserId.set(row.user_id, row.discord_username);
		}
		for (const id of casterIds) {
			if (!canonicalByUserId.has(id)) {
				return errorResponse(
					`Unknown or unlinkable user_id: ${id}`,
					400,
					cors,
					"INVALID_USER_ID",
				);
			}
		}
	}

	// Mint a stable id for any part the client added without one; dedupe against
	// ids already in the payload so an add can't collide with an existing part.
	const seenIds = new Set<string>();
	const parts: MatchPart[] = patch.parts.map((p) => {
		let id = p.id;
		if (!id || seenIds.has(id)) id = nanoid(12);
		seenIds.add(id);
		const streams: MatchPartStream[] = p.streams.map((stream) => ({
			url: stream.url,
			label: stream.label?.trim() ? stream.label.trim() : null,
		}));
		// Linked casters snapshot the canonical username; free-text casters keep
		// their typed name. Empty entries (neither set) are dropped.
		const casters: MatchPartCaster[] = p.casters
			.map((c) => {
				if (c.user_id) {
					return {
						user_id: c.user_id,
						name: canonicalByUserId.get(c.user_id) ?? null,
					};
				}
				const name = c.name?.trim();
				return { user_id: null, name: name ? name : null };
			})
			.filter((c) => c.user_id !== null || c.name !== null);
		return { id, scheduled_at: p.scheduled_at, casters, streams };
	});

	// Optimistic concurrency in a single conditional write: the UPDATE lands only
	// while the row is still at the rev the caller expected — the parts_rev the
	// editor loaded (expected_rev) or, for non-editor callers that omit it, the
	// rev we just read. A concurrent writer (another admin's save, a caster
	// sign-up) has since bumped parts_rev, so the WHERE matches nothing and we
	// 409 instead of silently erasing their change.
	const expectedRev = patch.expected_rev ?? match.parts_rev;
	// Predictions close at the first sitting (predictions.ts). The new lock is
	// derived from the lock this read saw, so the write is conditioned on that
	// lock as well as on parts_rev: a revert to pending (handleRetroEditMatch)
	// writes the lock without bumping parts_rev, and this write must not replace
	// the lock it set.
	const predictionLock = lockAfterScheduleEdit(
		match.prediction_lock_at,
		parts,
		Date.now(),
	);
	const write = await env.SHARE_DB.prepare(
		"UPDATE tournament_matches SET parts = ?, parts_rev = parts_rev + 1, prediction_lock_at = ? WHERE match_id = ? AND parts_rev = ? AND prediction_lock_at IS ?",
	)
		.bind(
			JSON.stringify(parts),
			predictionLock,
			matchId,
			expectedRev,
			match.prediction_lock_at,
		)
		.run();
	if (write.meta.changes === 0) {
		return errorResponse(
			"The match schedule changed while you were editing — reload and retry",
			409,
			cors,
			"CONFLICT",
		);
	}
	// Keep the derived caster index (migration 0034) in step with the blob we
	// just wrote. Same shared helper the self-service caster path calls, and it
	// re-derives from the stored value rather than from `parts` above, so a
	// removal is reflected as surely as an add.
	await syncMatchCasters(env, matchId);
	await bumpTournamentUpdatedAt(env, tournamentId);
	// Rate-limit ledger: this is what makes the shared per-user schedule budget
	// (read above via authedMatchScheduler) actually count PATCH edits. The
	// self-service caster path writes the same event_type, so scheduling a match
	// and signing up to cast draw from one 60/hr budget, exactly as limits.ts
	// describes. Best-effort: the edit already committed, so a ledger failure
	// must not fail the request. 24h retention bucket; the budget reads a 1h window.
	await env.EVENTS_DB.prepare(
		"INSERT INTO events (event_type, user_id) VALUES ('tournament_schedule', ?)",
	)
		.bind(a.userId)
		.run()
		.catch((e: unknown) => {
			logError("tournament_schedule_ledger_failed", e, { user_id: a.userId });
		});
	const updated = await loadMatch(env, matchId);
	await logTournamentAdminAction(
		env,
		a.userId,
		tournamentId,
		"match_schedule_patched",
		// Replace-all over a curated archive (stream/caster credits) with no
		// history table: record enough to spot and diagnose a destructive save —
		// the rev overwritten and the before/after part counts.
		{
			match_id: matchId,
			prev_parts_rev: match.parts_rev,
			prev_part_count: parseParts(match).length,
			new_part_count: parts.length,
		},
	);
	// Return the parsed parts we just wrote (canonical caster_name snapshotted)
	// rather than the raw row, whose `parts` is a JSON string. Caster display
	// names/avatars resolve on the GET/list serialize path, not here.
	return jsonResponse({ match: { ...updated, parts } }, 200, cors);
}

// ----------------------------------------------------------------------
// PATCH /v1/tournaments/:id/matches/:match_id — retro-edit
//
// Refuses with 409 DOWNSTREAM_BLOCKED when the edit would rewrite a result
// something later was built on. Swiss: any later round of the division has a
// non-pending match, or the tournament's status is championship
// (downstreamBlocked).
// Championship: the match this one feeds has been reported and neither of its
// seats would hold this match's winner (fedMatchBlockReason). Later rounds alone
// do not block a championship edit, so an admin can record a forfeit or a
// no-save result on a pending match while other pairs play on.
// ----------------------------------------------------------------------

export async function handleRetroEditMatch(
	tournamentId: string,
	matchId: string,
	request: Request,
	env: TournamentAdminEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const a = await authedTournament(tournamentId, request, env);
	if (!a.ok) return a.response;
	const { tournament } = a;
	const scoped = await loadMatchInTournament(env, matchId, tournamentId);
	if (!scoped) {
		return errorResponse("Match not found", 404, cors, "MATCH_NOT_FOUND");
	}
	const { match, round } = scoped;

	if (round.phase === "swiss") {
		const blockReason = await downstreamBlocked(
			env,
			tournament,
			round.division,
			round.round_number,
		);
		if (blockReason) {
			return errorResponse(blockReason, 409, cors, "DOWNSTREAM_BLOCKED");
		}
	}

	const body = await parseJsonBody(request, PatchMatchSchema, cors);
	if (!body.ok) return body.response;
	const patch = body.body;

	// winner_slot_id must be one of this match's two slots. Schema only
	// validates nanoid shape, so without this an admin could mark the
	// match as won by a stranger's slot.
	if (patch.winner_slot_id != null) {
		if (
			patch.winner_slot_id !== match.slot_a_id &&
			patch.winner_slot_id !== match.slot_b_id
		) {
			return errorResponse(
				"winner_slot_id must be one of slot_a_id or slot_b_id",
				400,
				cors,
				"WINNER_NOT_IN_MATCH",
			);
		}
		// Defense in depth: confirm the slot row actually exists in this
		// tournament. Guards against retro-editing a match that references
		// an orphaned slot ID.
		const winnerSlot = await loadSlotInTournament(
			env,
			patch.winner_slot_id,
			tournamentId,
		);
		if (!winnerSlot) {
			return errorResponse(
				"Winner slot not in tournament",
				400,
				cors,
				"SLOT_NOT_IN_TOURNAMENT",
			);
		}
	}

	// Status ↔ winner_slot_id invariant. status='pending' forbids a winner;
	// 'complete'/'forfeit' require one. Validated against the post-patch
	// state so callers may patch either field independently. The UI always
	// sends both, but we don't trust that.
	if (patch.status === "pending") {
		if (patch.winner_slot_id != null) {
			return errorResponse(
				"winner_slot_id must be null when status is 'pending'",
				400,
				cors,
				"WINNER_REQUIRES_NON_PENDING_STATUS",
			);
		}
		// Force-clear in case patch.winner_slot_id was absent. Mutates patch
		// so the existing UPDATE loop emits SET winner_slot_id = NULL.
		patch.winner_slot_id = null;
	}
	const postStatus = patch.status ?? match.status;
	const postWinner =
		"winner_slot_id" in patch ? patch.winner_slot_id : match.winner_slot_id;
	if (
		(postStatus === "complete" || postStatus === "forfeit") &&
		postWinner == null
	) {
		return errorResponse(
			"winner_slot_id is required when status is 'complete' or 'forfeit'",
			400,
			cors,
			"WINNER_REQUIRED_FOR_STATUS",
		);
	}

	const fragments: string[] = [];
	const binds: unknown[] = [];
	for (const [key, value] of Object.entries(patch)) {
		if (value === undefined) continue;
		fragments.push(`${key} = ?`);
		binds.push(value);
	}

	// Snapshot occupant on a forward transition (pending → non-pending);
	// clear it on a revert (non-pending → pending) so a subsequent re-report
	// captures fresh occupants.
	const goingNonPending =
		match.status === "pending" && postStatus !== "pending";
	const revertingToPending =
		match.status !== "pending" && postStatus === "pending";
	if (goingNonPending) {
		const slotA = await loadSlot(env, match.slot_a_id);
		const slotB = match.slot_b_id ? await loadSlot(env, match.slot_b_id) : null;
		fragments.push(
			"slot_a_username = ?",
			"slot_a_user_id = ?",
			"slot_b_username = ?",
			"slot_b_user_id = ?",
		);
		binds.push(
			slotA?.discord_username ?? null,
			slotA?.user_id ?? null,
			slotB?.discord_username ?? null,
			slotB?.user_id ?? null,
		);
	} else if (revertingToPending) {
		fragments.push(
			"slot_a_username = NULL",
			"slot_a_user_id = NULL",
			"slot_b_username = NULL",
			"slot_b_user_id = NULL",
			// The match was played: predictions on it stay closed.
			"prediction_lock_at = ?",
		);
		binds.push(lockAfterRevert(match.prediction_lock_at, Date.now()));
	}

	if (fragments.length === 0) return jsonResponse({ match }, 200, cors);

	// A championship edit that leaves this match's winner in neither seat of
	// the fed match: refused if that match was reported, else it is deleted
	// in the same batch (fedMatchStatements).
	let fedStatements: ReturnType<typeof fedMatchStatements> | null = null;
	if (round.phase === "championship" && match.match_index != null) {
		const position = {
			round_number: round.round_number,
			match_index: match.match_index,
		};
		const blockReason = await fedMatchBlockReason(
			env,
			tournamentId,
			position,
			postWinner ?? null,
		);
		if (blockReason) {
			return errorResponse(blockReason, 409, cors, "DOWNSTREAM_BLOCKED");
		}
		fedStatements = fedMatchStatements(
			env,
			tournamentId,
			position,
			matchId,
			postWinner ?? null,
		);
	}

	binds.push(matchId, ...(fedStatements?.guardBinds ?? []));
	const results = await env.SHARE_DB.batch([
		env.SHARE_DB.prepare(
			`UPDATE tournament_matches SET ${fragments.join(", ")}
			 WHERE match_id = ? ${fedStatements?.guardSql ?? ""}`,
		).bind(...binds),
		...(fedStatements ? [fedStatements.deleteStatement] : []),
	]);
	if (fedStatements && (results[0]?.meta?.changes ?? 0) === 0) {
		// The fed match was reported after fedMatchBlockReason read it.
		return errorResponse(
			"The match this one feeds was reported while the edit was in flight",
			409,
			cors,
			"DOWNSTREAM_BLOCKED",
		);
	}
	await bumpTournamentUpdatedAt(env, tournamentId);
	const updated = await loadMatch(env, matchId);
	await logTournamentAdminAction(
		env,
		a.userId,
		tournamentId,
		"match_retro_edited",
		{
			match_id: matchId,
			fields_changed: Object.keys(patch).filter(
				(k) => patch[k as keyof typeof patch] !== undefined,
			),
		},
	);
	if (fedStatements) {
		await logFedMatchDeleted(env, tournamentId, matchId, results[1]);
	}
	// Championship: any edit can make a pair ready, close a round or decide
	// the Final, including a winner flip whose fed match was just deleted.
	// Swiss: a forward transition (pending → non-pending) may complete the
	// round. A Swiss reverse transition is an intentional admin un-report and
	// leaves an already-generated next round alone.
	if (
		round.phase === "championship" ||
		(match.status === "pending" && postStatus !== "pending")
	) {
		await maybeAdvanceAfterMatchReport(env, matchId);
	}
	return jsonResponse({ match: updated }, 200, cors);
}

// The Swiss half of the retro-edit guard: an edit is refused while the
// tournament's status is championship, or once a later round of the same
// division has a reported match.
async function downstreamBlocked(
	env: TournamentEnv,
	tournament: TournamentRow,
	division: Division | null,
	roundNumber: number,
): Promise<string | null> {
	if (tournament.status === "championship") {
		return "Championship has started; Swiss edits would invalidate it";
	}
	const rounds = await loadRounds(env, tournament.tournament_id);
	const downstream = rounds.filter(
		(r) =>
			r.phase === "swiss" &&
			r.division === division &&
			r.round_number > roundNumber,
	);
	for (const r of downstream) {
		const cnt = await env.SHARE_DB.prepare(
			"SELECT COUNT(*) AS count FROM tournament_matches WHERE round_id = ? AND status != 'pending'",
		)
			.bind(r.round_id)
			.first<{ count: number }>();
		if (cnt && cnt.count > 0) {
			return `Round ${r.round_number} (${r.phase}${r.division ? ` div ${r.division}` : ""}) has reported matches`;
		}
	}
	return null;
}

// Correlated subquery assigning the next global match_number for a
// tournament: MAX(existing) + 1. Evaluated per-INSERT inside the writer's D1
// batch, so each statement sees the rows the prior statements in the batch
// inserted. A match keeps its number for as long as its row exists.
// A championship match after round 1 is numbered when it is created, so a
// round's numbers follow the order its pairs were decided, not bracket
// position. A deleted one (fedMatchStatements) frees its number: when it held
// the highest, the next match created takes it, and otherwise the sequence
// keeps a gap.
// Takes the tournament_id's placeholder: positional `?` by default, or an
// explicit `?N` for callers that number their parameters — a bare `?` mixed
// into a numbered statement would silently take max-used-index + 1, so the
// index has to be stated rather than inferred from where this lands.
const nextMatchNumberSql = (tournamentIdParam = "?") =>
	`(SELECT COALESCE(MAX(m2.match_number), 0) + 1
	FROM tournament_matches m2
	JOIN tournament_rounds r2 ON r2.round_id = m2.round_id
	WHERE r2.tournament_id = ${tournamentIdParam})`;

// Swiss / championship-transition variant: byes are never numbered (NULL).
// Championship rounds 2+ can't bye, so advanceChampionship uses the bare
// nextMatchNumberSql() instead. Binds two params in order: the match status,
// then the tournament_id.
const NEXT_MATCH_NUMBER_OR_NULL_FOR_BYE_SQL = `CASE WHEN ? = 'bye' THEN NULL ELSE ${nextMatchNumberSql()} END`;

// ----------------------------------------------------------------------
// POST /v1/tournaments/:id/transition-championship
//
// Body (optional): { override_ranks: [slot_id_1, slot_id_2, ...] }
// When provided, the flat list IS the bracket seed order (skipping the
// auto-promote-by-status logic). Used to (a) resolve full-cascade ties
// at any seed, or (b) promote non-clinched slots when too few clinched
// (INSUFFICIENT_QUALIFIERS case).
//
// Otherwise: auto-promote every slot with status='advanced' from both
// divisions, rank them as a combined list via the seeding cascade
// (losses → H2H → Buchholz cut-1 → opponents' Buchholz → cumulative →
// swiss seed; see standings.ts), then move each substitute to the seed their
// own games earn and swap adjacent same-record seeds to keep Swiss opponents
// apart until the semifinals (both in autoChampionshipSeedOrder). The result
// is the bracket seed order.
// ----------------------------------------------------------------------

export async function handleTransitionChampionship(
	tournamentId: string,
	request: Request,
	env: TournamentAdminEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const a = await authedTournament(tournamentId, request, env);
	if (!a.ok) return a.response;
	const { tournament } = a;
	if (tournament.status !== "swiss") {
		return errorResponse(
			"Tournament is not in 'swiss' phase",
			409,
			cors,
			"INVALID_PHASE",
		);
	}

	// Validate the request body before any state mutation. autoCloseRoundIfReady
	// below writes Swiss-round state, so a malformed body must be rejected first
	// — otherwise a bad request still mutates the tournament.
	const body = await parseJsonBody(request, TransitionChampionshipSchema, cors);
	if (!body.ok) return body.response;
	const override = body.body.override_ranks;

	// Auto-close any in_progress Swiss rounds that have all matches
	// reported. Pending matches (or pending-status rounds) still block.
	const rounds = await loadRounds(env, tournamentId);
	const swissRounds = rounds.filter((r) => r.phase === "swiss");
	const matches = await loadMatches(env, tournamentId);
	for (const r of swissRounds) {
		const closeResult = await autoCloseRoundIfReady(env, r, matches);
		if (!closeResult.ok) {
			return errorResponse(closeResult.reason, 409, cors, closeResult.code);
		}
	}

	const slots = await loadSlots(env, tournamentId);
	const matchRefs = await matchRefsForTournament(env, tournamentId, matches);
	const config = tournamentConfig(tournament);

	// Resolve the seed-ordered qualifier list.
	let seedOrder: string[];
	if (override) {
		// Override path: admin supplied the exact bracket seed order.
		if (override.length < 2) {
			return errorResponse(
				`override_ranks must include at least 2 slot IDs (got ${override.length})`,
				400,
				cors,
				"INVALID_OVERRIDE",
			);
		}
		const seen = new Set<string>();
		for (const slotId of override) {
			if (seen.has(slotId)) {
				return errorResponse(
					`Duplicate slot in override_ranks: ${slotId}`,
					400,
					cors,
					"INVALID_OVERRIDE",
				);
			}
			seen.add(slotId);
			const slot = slots.find((s) => s.slot_id === slotId);
			if (!slot) {
				return errorResponse(
					`Override slot ${slotId} not in tournament`,
					400,
					cors,
					"OVERRIDE_SLOT_NOT_IN_TOURNAMENT",
				);
			}
			if (slot.phase !== "swiss") {
				return errorResponse(
					`Override slot ${slotId} is not a swiss-phase slot`,
					400,
					cors,
					"OVERRIDE_SLOT_WRONG_PHASE",
				);
			}
		}
		seedOrder = [...override];
	} else {
		// Auto path: rank all swiss-phase slots across both divisions in a
		// single combined cascade (H2H within the combined tied set). Then
		// filter to status='advanced'.
		const swissSlots = slots
			.filter((s) => s.phase === "swiss")
			.map(slotRowToRef);
		const standings = computeStandings(swissSlots, matchRefs, config);
		const ranked = rankStandings(standings, matchRefs);
		// Withdrawn slots are excluded even if they'd clinched the win
		// threshold — an admin-withdrawn player won't play the bracket, so
		// they must not be seeded into it. Substitutes are seeded on their
		// own games, and adjacent same-record seeds may swap to keep Swiss
		// opponents apart until the semifinals (both in
		// autoChampionshipSeedOrder).
		const qualifiers = autoChampionshipSeedOrder(
			ranked,
			matchRefs,
			config,
			inheritedMatchIdsBySlot(slots, matches),
		);

		if (qualifiers.length < 2) {
			// Surface near-qualifiers (the full ranked list) so the admin's
			// override UI can present them.
			return errorResponse(
				`Only ${qualifiers.length} player(s) reached the win threshold; at least 2 needed. Use override_ranks to promote additional slots.`,
				409,
				cors,
				"INSUFFICIENT_QUALIFIERS",
				{
					qualifier_count: qualifiers.length,
					ranked: ranked.map((r) => ({
						slot_id: r.slot_id,
						rank: r.rank,
						wins: r.wins,
						losses: r.losses,
						status: r.status,
						buchholz_cut1: r.buchholz_cut1,
						cumulative: r.cumulative,
					})),
				},
			);
		}
		seedOrder = qualifiers;
	}

	// Build bracket structure from the seed order. Bracket size rounds up
	// to the next power of 2; non-power-of-2 qualifier counts produce R1
	// byes for top seeds.
	const round1 = buildChampionshipRound1(seedOrder.length);
	const roundId = nanoid(21);

	const statements: D1PreparedStatement[] = [];
	const championshipSlotIds: Record<number, string> = {};
	const championshipSlotBySwissSlot = new Map<string, string>();
	// For R1 byes we need to snapshot the occupant on the match row at
	// INSERT time. The championship slot row hasn't been committed yet
	// (the statements batch flushes after this loop), so capture identity
	// here keyed by the new slot_id and read it below.
	const champIdentityById: Record<
		string,
		{ discord_username: string | null; user_id: string | null }
	> = {};

	// Insert one championship slot per real qualifier (seeds 1..N where N
	// is seedOrder.length). Phantom seeds (N+1..bracket_size) do not get
	// championship_slot rows — they exist only as null slot_b_id in R1
	// bye matches.
	for (let i = 0; i < seedOrder.length; i++) {
		const sourceSlotId = seedOrder[i];
		const sourceSlot = slots.find((row) => row.slot_id === sourceSlotId);
		if (!sourceSlot) {
			return errorResponse(
				`Internal: source slot ${sourceSlotId} not found`,
				500,
				cors,
				"SOURCE_SLOT_MISSING",
			);
		}
		const seed = i + 1;
		const newSlotId = nanoid(21);
		championshipSlotIds[seed] = newSlotId;
		championshipSlotBySwissSlot.set(sourceSlotId, newSlotId);
		champIdentityById[newSlotId] = {
			discord_username: sourceSlot.discord_username,
			user_id: sourceSlot.user_id,
		};
		statements.push(
			env.SHARE_DB.prepare(
				`INSERT INTO tournament_slots
				   (slot_id, tournament_id, phase, division, championship_seed,
				    discord_username, discord_id, user_id, source_slot_id)
				 VALUES (?, ?, 'championship', NULL, ?, ?, ?, ?, ?)`,
			).bind(
				newSlotId,
				tournamentId,
				seed,
				sourceSlot.discord_username,
				sourceSlot.discord_id,
				sourceSlot.user_id,
				sourceSlotId,
			),
		);
	}

	statements.push(
		env.SHARE_DB.prepare(
			`INSERT INTO tournament_rounds
			   (round_id, tournament_id, phase, division, round_number, status,
			    generated_at, started_at)
			 VALUES (?, ?, 'championship', NULL, 1, 'in_progress',
			         datetime('now'), datetime('now'))`,
		).bind(roundId, tournamentId),
	);

	const mapsResult = parseMapPoolOrError(tournament, cors);
	if (!mapsResult.ok) return mapsResult.response;
	const mapPool = mapsResult.pool;

	// Map assignment: real matches (not byes) get a pool instance; byes get
	// null. Convert each round1 template to a Pairing (slot_b_id null for byes)
	// and run assignMapsToPairings, which handles null slot_b correctly
	// (returns map_pool_id=null, map_script=null).
	const matchPairings: Pairing[] = round1.matches.map((t) => ({
		slot_a_id: championshipSlotIds[t.seed_a]!,
		slot_b_id: t.is_bye ? null : championshipSlotIds[t.seed_b]!,
	}));
	const seed = `${tournamentId}|championship|r1`;
	const withMaps = assignMapsToPairings(
		matchPairings,
		mapPool,
		withSwissMapHistory(matchRefs, championshipSlotBySwissSlot),
		seed,
	);
	for (let i = 0; i < withMaps.length; i++) {
		const p = withMaps[i];
		const template = round1.matches[i];
		const matchId = nanoid(21);
		const status = template.is_bye ? "bye" : "pending";
		const winnerSlotId = template.is_bye ? p.slot_a_id : null;
		// pick_order_winner_slot_id: defaults to slot_b for real matches
		// (the player listed second chooses nation pick order or turn order).
		// NULL for byes.
		const pickOrderWinner = template.is_bye ? null : p.slot_b_id;
		// Snapshot occupant for byes (status='bye' is non-pending). Pending
		// matches leave snapshots NULL and resolve live until reported.
		const aIdentity = template.is_bye ? champIdentityById[p.slot_a_id] : null;
		const slotAUsername = aIdentity?.discord_username ?? null;
		const slotAUserId = aIdentity?.user_id ?? null;
		statements.push(
			env.SHARE_DB.prepare(
				`INSERT INTO tournament_matches
				   (match_id, round_id, slot_a_id, slot_b_id, map_pool_id, map_script,
				    pick_order_winner_slot_id, status, winner_slot_id, match_index,
				    slot_a_username, slot_a_user_id, match_number)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
				         ${NEXT_MATCH_NUMBER_OR_NULL_FOR_BYE_SQL})`,
			).bind(
				matchId,
				roundId,
				p.slot_a_id,
				p.slot_b_id,
				p.map_pool_id,
				p.map_script,
				pickOrderWinner,
				status,
				winnerSlotId,
				i + 1,
				slotAUsername,
				slotAUserId,
				status,
				tournamentId,
			),
		);
	}

	statements.push(
		env.SHARE_DB.prepare(
			`UPDATE tournaments SET status = 'championship', updated_at = datetime('now')
			 WHERE tournament_id = ?`,
		).bind(tournamentId),
	);
	await env.SHARE_DB.batch(statements);
	await logTournamentAdminAction(
		env,
		a.userId,
		tournamentId,
		"championship_transitioned",
		{
			round_id: roundId,
			qualifier_count: seedOrder.length,
			bracket_size: round1.bracket_size,
			byes: round1.bye_count,
			override: !!override,
		},
	);
	// Two adjacent byes decide a round 2 pair before anything is played (5
	// qualifiers: matches 3 and 4 of an 8 bracket), and no report will ever
	// name it.
	await advanceChampionship(env, tournamentId);
	return jsonResponse(
		{
			status: "championship",
			round_id: roundId,
			matches: withMaps.length,
			qualifier_count: seedOrder.length,
			bracket_size: round1.bracket_size,
			byes: round1.bye_count,
			seed_order: seedOrder,
		},
		201,
		cors,
	);
}

// ----------------------------------------------------------------------
// Helpers
// ----------------------------------------------------------------------

// Auto-close a Swiss round on the championship transition: if
// status='in_progress' and every match is non-pending, flip to
// status='complete', so the transition needs no explicit "Close round" step.
// A pending round or a pending match still blocks it.
async function autoCloseRoundIfReady(
	env: TournamentEnv,
	round: RoundRow,
	allMatches: MatchRow[],
): Promise<{ ok: true } | { ok: false; reason: string; code: string }> {
	if (round.status === "complete") return { ok: true };
	if (round.status === "pending") {
		return {
			ok: false,
			reason: `Round ${round.round_number}${round.division ? ` (div ${round.division})` : ""} hasn't been started yet`,
			code: "PRIOR_ROUND_NOT_STARTED",
		};
	}
	const roundMatches = allMatches.filter((m) => m.round_id === round.round_id);
	const pendingMatches = roundMatches.filter((m) => m.status === "pending");
	if (pendingMatches.length > 0) {
		return {
			ok: false,
			reason: `Round ${round.round_number}${round.division ? ` (div ${round.division})` : ""} has ${pendingMatches.length} unreported match(es)`,
			code: "PRIOR_ROUND_PENDING_MATCHES",
		};
	}
	await env.SHARE_DB.prepare(
		`UPDATE tournament_rounds SET status = 'complete', completed_at = datetime('now')
		 WHERE round_id = ?`,
	)
		.bind(round.round_id)
		.run();
	return { ok: true };
}

async function matchRefsForTournament(
	env: TournamentEnv,
	tournamentId: string,
	matchRows: MatchRow[],
) {
	const rounds = await loadRounds(env, tournamentId);
	const roundById = new Map(rounds.map((r) => [r.round_id, r]));
	return matchRows.map((m) => {
		const r = roundById.get(m.round_id)!;
		return matchRowToRef(m, {
			round_number: r.round_number,
			phase: r.phase,
			division: r.division,
		});
	});
}

// Build the D1 statements to insert a swiss round + its matches. Pure
// builder so the caller can batch with other writes (e.g. the start-
// tournament path atomically writes both divisions' Round 1 plus the
// status flip in one batch). Rounds are always created in_progress —
// the `pending` state was removed when the admin "Start round" button
// was dropped.
function buildSwissRoundStatements(
	env: TournamentEnv,
	tournament: TournamentRow,
	division: Division,
	nextRoundNumber: number,
	divSlots: SlotRef[],
	divMatchRefs: MatchRef[],
	pool: MapPoolEntry[],
	// For byes (status='bye' INSERTed below): snapshot the occupant identity
	// onto the match row at INSERT time so a later substitution doesn't
	// rewrite the bye card.
	slotIdentityById: Map<
		string,
		{ discord_username: string | null; user_id: string | null }
	>,
): { statements: D1PreparedStatement[]; roundId: string; matchCount: number } {
	const config = tournamentConfig(tournament);
	const seed = `${tournament.tournament_id}|swiss|${division}|r${nextRoundNumber}`;
	const pairings: Pairing[] = pairSwissRound(
		divSlots,
		divMatchRefs,
		nextRoundNumber,
		config,
	);
	const withMaps = assignMapsToPairings(pairings, pool, divMatchRefs, seed);

	const roundId = nanoid(21);
	const statements: D1PreparedStatement[] = [
		env.SHARE_DB.prepare(
			`INSERT INTO tournament_rounds
			   (round_id, tournament_id, phase, division, round_number, status,
			    generated_at, started_at)
			 VALUES (?, ?, 'swiss', ?, ?, 'in_progress',
			         datetime('now'), datetime('now'))`,
		).bind(roundId, tournament.tournament_id, division, nextRoundNumber),
	];
	for (let i = 0; i < withMaps.length; i++) {
		const p = withMaps[i];
		const matchId = nanoid(21);
		const isBye = p.slot_b_id === null;
		const status = isBye ? "bye" : "pending";
		const aIdentity = isBye ? slotIdentityById.get(p.slot_a_id) : null;
		statements.push(
			env.SHARE_DB.prepare(
				`INSERT INTO tournament_matches
				   (match_id, round_id, slot_a_id, slot_b_id, map_pool_id, map_script,
				    pick_order_winner_slot_id, status, winner_slot_id, match_index,
				    slot_a_username, slot_a_user_id, match_number)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
				         ${NEXT_MATCH_NUMBER_OR_NULL_FOR_BYE_SQL})`,
			).bind(
				matchId,
				roundId,
				p.slot_a_id,
				p.slot_b_id,
				p.map_pool_id,
				p.map_script,
				isBye ? null : p.slot_b_id, // default pick-order to slot_b
				status,
				isBye ? p.slot_a_id : null,
				i + 1,
				aIdentity?.discord_username ?? null,
				aIdentity?.user_id ?? null,
				status,
				tournament.tournament_id,
			),
		);
	}
	return { statements, roundId, matchCount: withMaps.length };
}

// System-triggered audit entry (no admin user_id). event_type is distinct
// from 'tournament_admin' so per-admin rate-limit queries naturally skip
// these rows and log inspection can separate human from automatic actions.
// Awaited for durability for the same reason as logTournamentAdminAction
// (issue #75); the .catch keeps a failed audit from breaking auto-advance.
async function logSystemTournamentAction(
	env: TournamentEnv & EventsEnv,
	tournamentId: string,
	action: string,
	extra?: Record<string, unknown>,
): Promise<void> {
	const metadata = JSON.stringify({
		action,
		tournament_id: tournamentId,
		...(extra ?? {}),
	});
	await env.EVENTS_DB.prepare(
		`INSERT INTO events (event_type, user_id, metadata)
		 VALUES ('tournament_system', NULL, ?)`,
	)
		.bind(metadata)
		.run()
		.catch((e: unknown) => {
			logError("tournament_system_audit_failed", e, {
				action,
				tournament_id: tournamentId,
			});
		});
}

// Called after a match is reported or edited: upload reports from
// cloud/src/games.ts, admin edits in handleRetroEditMatch and the forfeits a
// withdrawal records. A championship match hands over to advanceChampionship,
// whatever its round's state. For a Swiss match: if the match completes its
// round, this closes the round and generates the division's next round.
//
// Idempotent and best-effort: any failure logs but does not propagate.
// Skips when the work has already been done (race-safe against parallel
// reports racing the same round to completion).
//
// WHY Swiss concurrency is safe (so the next reader doesn't reach for a fault-
// injection harness): two reports completing the last matches of a round can
// both pass the `roundMatches.some(pending)` gate. The application guards —
// the `downstream`-exists check and the status-scoped WHERE clauses below —
// make the slower one a no-op in the common case. The hard backstop for a
// genuine read-then-write interleaving is the database: round + match inserts
// are pushed into a single transactional env.SHARE_DB.batch(...), and
// tournament_rounds has UNIQUE(tournament_id, phase, division, round_number)
// (migration 0006). A duplicate round insert fails that constraint, rolling
// the whole batch back (no orphan matches) into the try/catch. That key holds
// for Swiss only, where division is set; advanceChampionship has its own
// guards. Idempotency is pinned by
// test/integration/tournament/concurrent-advance.test.ts.
export async function maybeAdvanceAfterMatchReport(
	env: TournamentEnv & EventsEnv,
	matchId: string,
): Promise<void> {
	try {
		const match = await loadMatch(env, matchId);
		if (!match) return;
		const round = await loadRound(env, match.round_id);
		if (!round) return;
		if (round.phase === "championship") {
			await advanceChampionship(env, round.tournament_id);
			return;
		}
		const tournament = await loadTournamentById(env, round.tournament_id);
		if (!tournament) return;

		const allMatches = await loadMatches(env, tournament.tournament_id);
		const roundMatches = allMatches.filter(
			(m) => m.round_id === round.round_id,
		);
		if (roundMatches.some((m) => m.status === "pending")) return;

		const statements: D1PreparedStatement[] = [];

		// Close the just-completed round. WHERE guard makes the UPDATE
		// idempotent if a parallel report already closed it.
		if (round.status !== "complete") {
			statements.push(
				env.SHARE_DB.prepare(
					`UPDATE tournament_rounds SET status = 'complete', completed_at = datetime('now')
					 WHERE round_id = ? AND status != 'complete'`,
				).bind(round.round_id),
			);
		}

		const allRounds = await loadRounds(env, tournament.tournament_id);
		let auditAction = "round_closed";
		let auditMetadata: Record<string, unknown> = {
			round_id: round.round_id,
			phase: round.phase,
			division: round.division,
		};

		const division = round.division as Division;
		const downstream = allRounds.find(
			(r) =>
				r.phase === "swiss" &&
				r.division === division &&
				r.round_number > round.round_number,
		);
		if (
			!downstream &&
			round.round_number < tournament.swiss_max_rounds &&
			tournament.status === "swiss"
		) {
			const slots = await loadSlots(env, tournament.tournament_id);
			const divSlots = slots
				.filter((s) => s.phase === "swiss" && s.division === division)
				.map(slotRowToRef);
			const matchRefs = await matchRefsForTournament(
				env,
				tournament.tournament_id,
				allMatches,
			);
			const divMatchRefs = matchRefs.filter((m) => m.division === division);
			const mapPool = parseMapPool(tournament);
			const slotIdentityById = new Map(
				slots
					.filter((s) => s.phase === "swiss")
					.map((s) => [
						s.slot_id,
						{ discord_username: s.discord_username, user_id: s.user_id },
					]),
			);
			const built = buildSwissRoundStatements(
				env,
				tournament,
				division,
				round.round_number + 1,
				divSlots,
				divMatchRefs,
				mapPool,
				slotIdentityById,
			);
			statements.push(...built.statements);
			auditAction = "round_generated";
			auditMetadata = {
				phase: "swiss",
				division,
				round_number: round.round_number + 1,
				round_id: built.roundId,
			};
		}

		if (statements.length === 0) return;

		statements.push(
			env.SHARE_DB.prepare(
				"UPDATE tournaments SET updated_at = datetime('now') WHERE tournament_id = ?",
			).bind(tournament.tournament_id),
		);
		await env.SHARE_DB.batch(statements);
		await logSystemTournamentAction(
			env,
			tournament.tournament_id,
			auditAction,
			auditMetadata,
		);
	} catch (e) {
		logError("tournament_auto_advance_failed", e, { match_id: matchId });
	}
}

// The championship advances one match at a time (issue #488). Each call:
//   - creates every missing match whose two feeders both have a winner
//     (readyChampionshipMatches), with its map drawn at that moment;
//   - closes every round whose expected matches all exist and are decided;
//   - completes the tournament once the Final is decided.
// It reads the whole bracket rather than the match just reported, so it also
// creates what no report names: adjacent byes at the transition, a pair
// decided again after a revert, and a round that was under way when this
// shipped. Round shape comes from round 1's match count, never from the rows
// a later round holds, because a later round fills in as its pairs decide.
//
// Concurrency. Two reports can decide both feeders of one match, or two pairs
// of one round, at the same moment, and both calls then read the same missing
// rows. Every write re-checks at insert time:
//   - the round row is inserted only where none exists for that round number
//     (the round's unique key does not apply: a championship round's division
//     is NULL, and SQLite treats NULLs as distinct);
//   - the match insert takes that round's id by lookup, so it cannot fail on
//     a round row the other call created, and does nothing on a conflict with
//     the (round_id, match_index) index (migration 0068);
//   - the match insert also requires both feeders to still hold the winners
//     it seats, so an edit that landed first is not undone;
//   - a round closes only if its row count and pending count still allow it.
// Best-effort like maybeAdvanceAfterMatchReport: failures log and return.
async function advanceChampionship(
	env: TournamentEnv & EventsEnv,
	tournamentId: string,
): Promise<void> {
	try {
		const tournament = await loadTournamentById(env, tournamentId);
		if (!tournament || tournament.status !== "championship") return;
		const [rounds, matches, slots] = await Promise.all([
			loadRounds(env, tournamentId),
			loadMatches(env, tournamentId),
			loadSlots(env, tournamentId),
		]);
		const state = championshipShape(rounds, matches);
		if (state.round1MatchCount === 0) return;
		const totalRounds = championshipRoundCount(state.round1MatchCount);

		const statements: D1PreparedStatement[] = [];
		// Audit entries, each written only if its statement changed a row.
		const audits: {
			statement: number;
			action: string;
			metadata: Record<string, unknown>;
		}[] = [];

		const ready = readyChampionshipMatches(
			state.matches.flatMap((m) =>
				m.match_index == null ? [] : [{ ...m, match_index: m.match_index }],
			),
			state.round1MatchCount,
			slots,
		);
		if (ready.length > 0) {
			const pool = parseMapPool(tournament);
			const history = withSwissMapHistory(
				await matchRefsForTournament(env, tournamentId, matches),
				indexChampionshipSlotsBySwissSlot(slots),
			);
			// The scripts each round already holds, the spread preference's
			// input. A match created below adds its script for the next one.
			const usedScripts = new Map<number, Set<string>>();
			const roundInserted = new Set<number>();
			for (const m of ready) {
				const roundRow = state.rounds.find(
					(r) => r.round_number === m.round_number,
				);
				let used = usedScripts.get(m.round_number);
				if (!used) {
					used = roundRow
						? scriptsUsedInRound(matches, roundRow.round_id)
						: new Set<string>();
					usedScripts.set(m.round_number, used);
				}
				const entry = assignChampionshipMatchMap(
					tournamentId,
					m,
					pool,
					history,
					used,
				);
				if (!roundRow && !roundInserted.has(m.round_number)) {
					roundInserted.add(m.round_number);
					statements.push(
						env.SHARE_DB.prepare(
							`INSERT INTO tournament_rounds
							   (round_id, tournament_id, phase, division, round_number, status,
							    generated_at, started_at)
							 SELECT ?1, ?2, 'championship', NULL, ?3, 'in_progress',
							        datetime('now'), datetime('now')
							 WHERE NOT EXISTS (SELECT 1 FROM tournament_rounds
							                   WHERE tournament_id = ?2 AND phase = 'championship'
							                     AND round_number = ?3)`,
						).bind(nanoid(21), tournamentId, m.round_number),
					);
				}
				const matchId = nanoid(21);
				// Numbered parameters, so nextMatchNumberSql is handed the
				// tournament id's index (?2). Pick order defaults to slot_b
				// (?4), as in every other pending-match insert.
				statements.push(
					env.SHARE_DB.prepare(
						`INSERT INTO tournament_matches
						   (match_id, round_id, slot_a_id, slot_b_id, map_pool_id, map_script,
						    pick_order_winner_slot_id, status, winner_slot_id, match_index,
						    match_number)
						 SELECT ?1, r.round_id, ?3, ?4, ?5, ?6, ?4, 'pending', NULL, ?7,
						        ${nextMatchNumberSql("?2")}
						 FROM tournament_rounds r
						 WHERE r.tournament_id = ?2 AND r.phase = 'championship'
						   AND r.round_number = ?8
						   AND EXISTS (SELECT 1 FROM tournament_matches fa
						               WHERE fa.match_id = ?9 AND fa.winner_slot_id = ?3)
						   AND EXISTS (SELECT 1 FROM tournament_matches fb
						               WHERE fb.match_id = ?10 AND fb.winner_slot_id = ?4)
						 ORDER BY r.round_id LIMIT 1
						 ON CONFLICT (round_id, match_index) DO NOTHING`,
					).bind(
						matchId,
						tournamentId,
						m.slot_a_id,
						m.slot_b_id,
						entry.id,
						entry.script,
						m.match_index,
						m.round_number,
						m.feeder_a_match_id,
						m.feeder_b_match_id,
					),
				);
				audits.push({
					statement: statements.length - 1,
					action: "championship_match_created",
					metadata: {
						match_id: matchId,
						round_number: m.round_number,
						match_index: m.match_index,
						slot_a_id: m.slot_a_id,
						slot_b_id: m.slot_b_id,
						map_pool_id: entry.id,
					},
				});
			}
		}

		// A round closes when every match it will hold exists and none is
		// pending. The matches created above are pending, so they close
		// nothing.
		for (const r of state.rounds) {
			if (r.status === "complete") continue;
			const expected = championshipRoundMatchCount(
				state.round1MatchCount,
				r.round_number,
			);
			const held = state.matches.filter((m) => m.round_id === r.round_id);
			if (held.length !== expected) continue;
			if (held.some((m) => m.status === "pending")) continue;
			statements.push(
				env.SHARE_DB.prepare(
					`UPDATE tournament_rounds SET status = 'complete', completed_at = datetime('now')
					 WHERE round_id = ?1 AND status != 'complete'
					   AND (SELECT COUNT(*) FROM tournament_matches WHERE round_id = ?1) = ?2
					   AND NOT EXISTS (SELECT 1 FROM tournament_matches
					                   WHERE round_id = ?1 AND status = 'pending')`,
				).bind(r.round_id, expected),
			);
			audits.push({
				statement: statements.length - 1,
				action: "round_closed",
				metadata: {
					round_id: r.round_id,
					phase: r.phase,
					division: r.division,
				},
			});
		}

		// The tournament completes when the Final is decided.
		const finalRound = state.rounds.find((r) => r.round_number === totalRounds);
		const final = state.matches.find(
			(m) => m.round_number === totalRounds && m.match_index === 1,
		);
		if (finalRound && final?.winner_slot_id != null) {
			statements.push(
				env.SHARE_DB.prepare(
					`UPDATE tournaments
					 SET status = 'complete',
					     completed_at = datetime('now'),
					     updated_at = datetime('now')
					 WHERE tournament_id = ?1 AND status = 'championship'
					   AND EXISTS (SELECT 1 FROM tournament_matches
					               WHERE match_id = ?2 AND winner_slot_id IS NOT NULL)`,
				).bind(tournamentId, final.match_id),
			);
			audits.push({
				statement: statements.length - 1,
				action: "tournament_completed",
				metadata: { round_id: finalRound.round_id },
			});
		}

		if (statements.length === 0) return;
		statements.push(
			env.SHARE_DB.prepare(
				"UPDATE tournaments SET updated_at = datetime('now') WHERE tournament_id = ?",
			).bind(tournamentId),
		);
		const results = await env.SHARE_DB.batch(statements);
		for (const a of audits) {
			if ((results[a.statement]?.meta?.changes ?? 0) === 0) continue;
			await logSystemTournamentAction(env, tournamentId, a.action, a.metadata);
		}
	} catch (e) {
		logError("tournament_auto_advance_failed", e, {
			tournament_id: tournamentId,
		});
	}
}

// FROM and WHERE for the championship match at one bracket position, as
// alias `f`. Takes the placeholders for tournament_id, round_number and
// match_index: positional `?` by default, or explicit `?N` for a statement
// that numbers its parameters (see nextMatchNumberSql).
const championshipMatchAtSql = (
	tournamentIdParam = "?",
	roundNumberParam = "?",
	matchIndexParam = "?",
) =>
	`FROM tournament_matches f
	 JOIN tournament_rounds fr ON fr.round_id = f.round_id
	 WHERE fr.tournament_id = ${tournamentIdParam} AND fr.phase = 'championship'
	   AND fr.round_number = ${roundNumberParam} AND f.match_index = ${matchIndexParam}`;

// An edit to the winner of a championship match, and the match it feeds.
// The fed match was derived from this match's old winner. An edit that
// leaves the new winner out of the fed match has to deal with that match.
// Every writer of a decided match's winner follows this, such as
// linkTournamentMatch (games.ts) when an admin uploads a save to a match
// already reported.
//   - The fed match is reported: the edit is refused.
//   - It is pending: it is deleted in the same batch as the edit, and
//     advanceChampionship creates it again once both its feeders are
//     decided, with the current winners and a new map draw. Its schedule,
//     casters and picks go with it.
//   - It does not exist, or one of its seats already holds the new winner:
//     nothing.
// One level is enough: a pending match has no winner, so nothing after it was
// derived from it.
//
// The new winner can be in either seat of the fed match. Seats go by
// championship seed (readyChampionshipMatches). Checking both seats is still
// exact: the other seat holds the other feeder's winner, who comes from a
// different part of the bracket and so is never a player in this match.
//
// Every check compares the fed match's seats with the new winner rather than
// the old winner with the new one, so a fed match left behind by an edit made
// before this rule existed is also caught.
//
// fedMatchBlockReason reads ahead of the write for a clear refusal. The write
// does not trust that read: fedMatchStatements finds the fed match by its
// bracket position inside the batch, so a fed match created or reported
// between the read and the write is still handled.
export async function fedMatchBlockReason(
	env: TournamentEnv,
	tournamentId: string,
	from: BracketPosition,
	newWinnerSlotId: string | null,
): Promise<string | null> {
	const fed = fedChampionshipMatch(from);
	const row = await env.SHARE_DB.prepare(
		`SELECT f.status, f.slot_a_id, f.slot_b_id ${championshipMatchAtSql()}`,
	)
		.bind(tournamentId, fed.round_number, fed.match_index)
		// A match after round 1 is never a bye, so both seats are filled.
		.first<{ status: string; slot_a_id: string; slot_b_id: string }>();
	if (
		!row ||
		row.slot_a_id === newWinnerSlotId ||
		row.slot_b_id === newWinnerSlotId ||
		row.status === "pending"
	) {
		return null;
	}
	return `Round ${fed.round_number} match ${fed.match_index} was played by this match's winner and has been reported`;
}

// The two pieces a writer adds to its batch. `guardSql` goes on the end of
// the writer's UPDATE of the edited match (positional binds, appended after
// the writer's own): the UPDATE does nothing while the fed match is reported
// with the new winner in neither seat. `deleteStatement` goes after the
// UPDATE. It deletes the fed match while it is pending with the new winner in
// neither seat, and only once the edited match holds the new winner, so an
// UPDATE that did nothing leaves the fed match alone. It returns the deleted
// row for logFedMatchDeleted.
export function fedMatchStatements(
	env: TournamentEnv,
	tournamentId: string,
	from: BracketPosition,
	editedMatchId: string,
	newWinnerSlotId: string | null,
): {
	guardSql: string;
	guardBinds: unknown[];
	deleteStatement: D1PreparedStatement;
} {
	const fed = fedChampionshipMatch(from);
	const position = [tournamentId, fed.round_number, fed.match_index];
	return {
		guardSql: `AND NOT EXISTS (
		             SELECT 1 ${championshipMatchAtSql()}
		               AND f.status != 'pending'
		               AND f.slot_a_id IS NOT ? AND f.slot_b_id IS NOT ?)`,
		guardBinds: [...position, newWinnerSlotId, newWinnerSlotId],
		deleteStatement: env.SHARE_DB.prepare(
			`DELETE FROM tournament_matches
			 WHERE match_id IN (
			         SELECT f.match_id ${championshipMatchAtSql("?1", "?2", "?3")}
			           AND f.status = 'pending'
			           AND f.slot_a_id IS NOT ?4 AND f.slot_b_id IS NOT ?4)
			   AND EXISTS (SELECT 1 FROM tournament_matches
			               WHERE match_id = ?5 AND winner_slot_id IS ?4)
			 RETURNING match_id, match_number`,
		).bind(...position, newWinnerSlotId, editedMatchId),
	};
}

// Audit entry for the fed match deleteStatement removed, if it removed one.
export async function logFedMatchDeleted(
	env: TournamentEnv & EventsEnv,
	tournamentId: string,
	editedMatchId: string,
	deleteResult: D1Result | undefined,
): Promise<void> {
	const rows = (deleteResult?.results ?? []) as {
		match_id: string;
		match_number: number | null;
	}[];
	for (const fed of rows) {
		await logSystemTournamentAction(
			env,
			tournamentId,
			"championship_match_deleted",
			{
				match_id: fed.match_id,
				match_number: fed.match_number,
				feeder_match_id: editedMatchId,
			},
		);
	}
}
