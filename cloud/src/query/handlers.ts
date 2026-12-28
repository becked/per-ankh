// HTTP handlers for the ad-hoc query surface.
//
//   GET /v1/query/catalog — the vocabulary a question may be composed from
//   GET /v1/query         — run one composed question
//   POST /v1/query/ask    — translate a question in plain language into one
//
// The catalog is served rather than baked into the client for the reason the
// Worker's own notes give about second implementations: a copy of the
// allowlist in the frontend would drift from the one the compiler enforces,
// and the drift would show up as a picker offering a column that 400s. Its
// columns are constant data; the value rosters beside them are D1 reads,
// which is why the catalog spends the same per-IP budget as a question.

import { buildAvatarUrl } from "../auth";
import { sessionFromRequest } from "../session";
import type { SessionEnv } from "../session";
import {
	cloudCorsHeaders,
	errorResponse,
	getClientIp,
	jsonResponse,
	parseJsonBody,
} from "../util";
import { ceilingFrom, enforceReadRateLimit } from "../read-budget";
import {
	runMetered,
	type AiLedgerEnv,
	type AskSource,
	type MeteredResult,
} from "../ai-usage";
import type { ReadBudget } from "../read-budget";
import { logError, setLogField, setLogFields } from "../log";
import type { EventsEnv, QueryableD1 } from "../d1";
import { AskQuestionSchema } from "../schemas/query";
import {
	askCacheKey,
	readCachedAnswer,
	writeCachedAnswer,
	type CachedAnswer,
} from "./ask-cache";
import {
	countQuestionsSince,
	RESERVED_QUESTION_USAGE,
	settledUsage,
} from "./ask-usage";
import {
	ASK_DISABLED_KEY,
	ASK_MODEL,
	ASK_SESSION_AFFINITY,
	askQuestion,
	rosterVocabulary,
	type RosterVocabulary,
	type AskOutcome,
} from "./ask";
import { compileQuery, type ResultColumn } from "./compile";
import {
	canonicalSelection,
	parseSelection,
	type QuerySelection,
} from "./select";
import {
	filterByKey,
	measureByKey,
	PLAYER_ROSTER_SQL,
	serializeCatalog,
	sourceByKey,
	TOURNAMENT_ROSTER_SQL,
	type CatalogMeasure,
	type CatalogRosterOption,
	type QuerySource,
} from "./catalog";

export interface QueryEnv extends SessionEnv, EventsEnv {
	SHARE_DB: QueryableD1;
	ALLOWED_ORIGINS: string;
	// Per-IP hourly ceiling on the ad-hoc read budget. Optional: unset falls
	// back to the constant below.
	AD_HOC_QUERY_PER_HOUR?: string;
}

// Per-IP budget for a composed question.
//
// Its own budget, and specifically not a share of `global_stats_view`.
// stats/handlers.ts records why a budget is never pooled: a shared one lets
// whichever surface is busier decide when the other starts refusing, which is
// the coupling that took the tournament pages down on 2026-08-05. The reason
// bites harder here than anywhere else on the API, because this is the one
// endpoint whose cost per request the caller chooses — a count over
// `wonder_events` and an average over `game_player_turn` are the same request
// to the ceiling and are not the same query — so its ceiling has to move
// independently of the stats bundles'.
//
// A question spends it, and so does the catalog the builder needs before it can
// compose one. The catalog takes this budget rather than one of its own for the
// reason `/v1/stats/records` shares `global_stats_view` — it is the same
// surface and the same visitor asking, so a separate ceiling would only let one
// of the page's two reads starve the other. It is also a D1 reader, not the
// constant-data route it started as: PLAYER_ROSTER_SQL, for example, reads the
// seat-owner fragment, which scans every public seat.
//
// 300, not the 600 the other read budgets share, because the fan-out is
// different in both directions: an Explore load is one catalog read and each
// question after it is one more, so 300 is a page load and 299 questions an
// hour per address, and a question is the most expensive read here rather than
// the cheapest. What the right number is depends on the per-request cost nobody
// has measured yet — which is the number this surface exists to produce — so it
// is a var (`AD_HOC_QUERY_PER_HOUR`) and expected to move once there is data to
// move it against.
//
// The default only — read the effective ceiling with adHocQueryPerHour().
export const AD_HOC_QUERY_PER_HOUR = 300;

export function adHocQueryPerHour(env: {
	AD_HOC_QUERY_PER_HOUR?: string;
}): number {
	return ceilingFrom(
		env.AD_HOC_QUERY_PER_HOUR,
		AD_HOC_QUERY_PER_HOUR,
		"AD_HOC_QUERY_PER_HOUR",
	);
}

const QUERY_BUDGET: ReadBudget = {
	eventType: "ad_hoc_query_view",
	message: "Query rate limit exceeded",
	code: "RATE_LIMIT_AD_HOC_QUERY",
};

// Each route here answers the way the public stats reads do: storable by a
// shared cache, no browser cache. What is in the key is the whole of what
// decides the body — the path and query string — which is what
// `canonicalSelection` is for: two spellings of one question would otherwise be
// two entries and two scans.
//
// The directive is a literal at each call site rather than built from a number
// here, because the inventory in shared-cache-routes.test.ts scans for the
// literal: a template would hide the sites from the count whose job is to put
// them in a diff.
function queryResponse(
	body: Record<string, unknown>,
	cors: Record<string, string>,
	cacheControl: string,
): Response {
	return new Response(JSON.stringify(body), {
		status: 200,
		headers: {
			"Content-Type": "application/json",
			"Cache-Control": cacheControl,
			...cors,
		},
	});
}

// The two served rosters: the tournaments and the accounts a question can
// name. A typed name is matched against them, and a filter's value is named
// from them.
async function loadTournamentRoster(
	db: QueryableD1,
): Promise<CatalogRosterOption[]> {
	const { results } = await db.prepare(TOURNAMENT_ROSTER_SQL).all<{
		tournament_id: string;
		name: string;
	}>();
	return results.map((r) => ({ value: r.tournament_id, label: r.name }));
}

async function loadPlayerRoster(
	db: QueryableD1,
): Promise<CatalogRosterOption[]> {
	const { results } = await db.prepare(PLAYER_ROSTER_SQL).all<{
		user_id: string;
		display_name: string;
		discord_id: string;
		avatar_hash: string | null;
	}>();
	return results.map((r) => ({
		value: r.user_id,
		label: r.display_name,
		// The account's avatar, so a player reads here the way it reads on
		// /players and in a game's seat list. Built from the two columns rather
		// than stored: buildAvatarUrl is the one place that knows the CDN path
		// and the default-avatar fallback for an account with no hash.
		icon: buildAvatarUrl(r.discord_id, r.avatar_hash),
	}));
}

const ROSTER_LOADERS: Record<
	RosterVocabulary,
	(db: QueryableD1) => Promise<CatalogRosterOption[]>
> = {
	player: loadPlayerRoster,
	tournament: loadTournamentRoster,
};

// A roster that only names values. A failed read is logged as `failureEvent`
// and gives an empty roster, so the caller still answers.
async function loadRosterOrEmpty(
	db: QueryableD1,
	vocabulary: RosterVocabulary,
	failureEvent: string,
): Promise<CatalogRosterOption[]> {
	try {
		return await ROSTER_LOADERS[vocabulary](db);
	} catch (err) {
		logError(failureEvent, err, { vocabulary });
		return [];
	}
}

// The question's *shape* as log fields, never its values: a filter on
// `player_name` carries a player's name, and PII does not go in a log field.
// The shape is what makes read cost per question measurable, which is the
// number this surface was built to produce.
export function selectionShapeFields(
	selection: QuerySelection,
): Record<string, unknown> {
	return {
		query_source: selection.source,
		query_measure: selection.measure,
		query_dimensions: selection.dimensions.join(","),
		query_share: selection.share.map((f) => f.key).join(","),
		query_filters: selection.filters.map((f) => f.key).join(","),
	};
}

function logSelectionShape(selection: QuerySelection): void {
	setLogFields(selectionShapeFields(selection));
}

// GET /v1/query/catalog — the dimensions, measures and filters a selection may
// name, per source, and the value rosters only this side knows.
//
// Public, and the same bytes for everyone: the columns are constant data, and
// both rosters served with them — the tournaments a question can be asked
// about (TOURNAMENT_ROSTER_SQL) and the accounts it can be asked about
// (PLAYER_ROSTER_SQL) — are viewer-independent by construction. So there is no
// aggregation to gate and no session required.
//
// On the ad-hoc budget even so, because it is two D1 reads rather than the
// constant-data route it started as: a scan of `tournaments`, and the
// seat-owner fragment's scan of every public seat. The edge TTL is
// not a substitute — matchRoute keys on the pathname alone, so
// `/v1/query/catalog?x=1` reaches this handler and is its own cache entry —
// which is what the per-IP gate bounds. Charged before the reads, as a question
// is charged before its own.
//
// It still takes a longer edge TTL than a question does. A question's answer
// moves whenever a game is uploaded; this moves only on a deploy, when a
// tournament's first match is reported, or when an account gains its first seat
// (SEAT_OWNERS_SQL, online-ids.ts).
//
// A failed roster read serves the columns with an empty one rather than a 500,
// and the two fail independently: the builder's other fifteen pickers and every
// typed filter still work, and a filter whose roster is missing falls back to
// the typed token every one of them took before it had a roster at all.
//
// It carries no flag for the ask off switch (POST /v1/query/ask). The edge
// holds this response for five minutes, so a flag here would trail the switch;
// the page learns the state from a refused question instead.
export async function handleQueryCatalog(
	request: Request,
	env: Pick<
		QueryEnv,
		"ALLOWED_ORIGINS" | "SHARE_DB" | "EVENTS_DB" | "AD_HOC_QUERY_PER_HOUR"
	>,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);

	const limited = await enforceReadRateLimit(
		env,
		request,
		cors,
		QUERY_BUDGET,
		adHocQueryPerHour(env),
	);
	if (limited) return limited;

	const rosters: Record<RosterVocabulary, CatalogRosterOption[]> = {
		tournament: await loadRosterOrEmpty(
			env.SHARE_DB,
			"tournament",
			"query_catalog_roster_failed",
		),
		player: await loadRosterOrEmpty(
			env.SHARE_DB,
			"player",
			"query_catalog_player_roster_failed",
		),
	};
	return queryResponse(
		serializeCatalog(rosters) as unknown as Record<string, unknown>,
		cors,
		"public, max-age=0, s-maxage=300",
	);
}

// The rosters the selections' share conditions and filters name their values
// in, one per vocabulary that rosterVocabulary gives. Selections with no such
// condition or filter read nothing.
// A failed read is logged and leaves that roster empty, so the values read as
// their ids.
export async function loadSelectionRosters(
	db: QueryableD1,
	selections: readonly QuerySelection[],
): Promise<Record<string, CatalogRosterOption[]>> {
	const rosters: Record<string, CatalogRosterOption[]> = {};
	for (const selection of selections) {
		const source = sourceByKey(selection.source);
		for (const filter of [...selection.share, ...selection.filters]) {
			const spec = source ? filterByKey(source, filter.key) : null;
			const vocabulary = spec ? rosterVocabulary(spec) : null;
			if (!vocabulary || Object.hasOwn(rosters, vocabulary)) continue;
			rosters[vocabulary] = await loadRosterOrEmpty(
				db,
				vocabulary,
				"query_selection_roster_failed",
			);
		}
	}
	return rosters;
}

// What a question answers. GET /v1/query serves it as its body.
export interface QueryAnswer {
	// The canonical spelling of the question.
	selection: string;
	source: string;
	columns: Pick<ResultColumn, "key" | "label" | "role" | "type">[];
	rows: Record<string, string | number | null>[];
	row_count: number;
	// Whether the row cap left rows out.
	truncated: boolean;
	measure: Pick<CatalogMeasure, "key" | "label" | "unit">;
}

export type QueryRun =
	| { ok: true; answer: QueryAnswer; source: QuerySource }
	| {
			ok: false;
			status: 400 | 500;
			code: "INVALID_QUERY" | "QUERY_FAILED";
			message: string;
	  };

// Run one composed question: parse it, compile it, read D1 and shape the rows.
// The one place a selection becomes a statement, so every surface that
// answers a question answers it the same. Who may run it, and how often, is
// the caller's to decide before this.
export async function runQuery(
	db: QueryableD1,
	params: URLSearchParams,
): Promise<QueryRun> {
	const parsed = parseSelection(params);
	if (!parsed.ok) {
		return {
			ok: false,
			status: 400,
			code: "INVALID_QUERY",
			message: parsed.message,
		};
	}
	const { selection, source } = parsed;
	const measure = measureByKey(source, selection.measure);
	if (!measure) {
		// Unreachable — parseSelection resolved it against the same catalog.
		return {
			ok: false,
			status: 400,
			code: "INVALID_QUERY",
			message: "Unknown measure",
		};
	}

	logSelectionShape(selection);

	const compiled = compileQuery(source, selection);

	let results: Record<string, unknown>[];
	try {
		const result = await db
			.prepare(compiled.sql)
			.bind(...compiled.binds)
			.all<Record<string, unknown>>();
		results = result.results ?? [];
	} catch (e) {
		// The statement is composed from catalog literals, so a failure here is
		// the engine rather than the question — a timeout, or a selection whose
		// cost D1 refused. Answered as a 500 naming neither, with the shape
		// already on the log line above.
		logError("ad_hoc_query_failed", e, {
			query_source: selection.source,
			query_measure: selection.measure,
		});
		return {
			ok: false,
			status: 500,
			code: "QUERY_FAILED",
			message: "Query failed",
		};
	}

	// The statement reads one row past the cap (compileQuery).
	const truncated = results.length > selection.limit;
	const rows = results.slice(0, selection.limit).map((row) => {
		const out: Record<string, string | number | null> = {};
		for (const column of compiled.columns) {
			const value = row[column.alias];
			out[column.key] =
				value === undefined || value === null
					? null
					: (value as string | number);
		}
		return out;
	});

	return {
		ok: true,
		source,
		answer: {
			selection: canonicalSelection(selection),
			source: source.key,
			columns: compiled.columns.map((c) => ({
				key: c.key,
				label: c.label,
				role: c.role,
				type: c.type,
			})),
			rows,
			row_count: rows.length,
			truncated,
			measure: {
				key: measure.key,
				label:
					compiled.columns.find((c) => c.role === "measure")?.label ??
					measure.label,
				unit: measure.unit,
			},
		},
	};
}

// GET /v1/query — run one composed question.
//
// Session required, for the reason `/v1/stats` requires one: the payload is
// not viewer-dependent (`is_public = 1` is the whole visibility rule, and the
// catalog is the whole column allowlist), so what the session gates is who may
// spend an ad-hoc aggregation. Checked ahead of the budget, as handleGlobalStats
// does it, so a request that reads nothing spends none of an address's slots.
//
// Nothing is kept in KV, unlike the stats bundles. A selection is any
// combination of catalog keys, so there is no bounded set of answers to warm,
// and the shared edge entry is the only cache an answer has.
export async function handleQuery(
	request: Request,
	env: QueryEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);

	const session = await sessionFromRequest(env, request);
	if (!session) {
		return errorResponse("Authentication required", 401, cors, "UNAUTHORIZED");
	}

	const limited = await enforceReadRateLimit(
		env,
		request,
		cors,
		QUERY_BUDGET,
		adHocQueryPerHour(env),
	);
	if (limited) return limited;

	const run = await runQuery(env.SHARE_DB, new URL(request.url).searchParams);
	if (!run.ok) return errorResponse(run.message, run.status, cors, run.code);
	return queryResponse(
		{ ...run.answer },
		cors,
		"public, max-age=0, s-maxage=60",
	);
}

// ---------- POST /v1/query/ask ----------

// AiLedgerEnv carries the Workers AI binding, for the model call that
// translates the question, and the AI budgets' vars.
export interface QueryAskEnv extends QueryEnv, AiLedgerEnv {
	// The ask limits. Optional: unset falls back to the constants below.
	PER_USER_QUERY_ASKS_PER_DAY?: string;
	PER_IP_QUERY_ASKS_PER_HOUR?: string;
	GLOBAL_QUERY_ASKS_PER_HOUR?: string;
}

// The ask limits, all counted over the `ask` rows of `ai_usage`
// (ask-usage.ts): one row per question that reaches the model, so a retry is
// not a second question and a question answered from the answer cache is not
// one at all.
//
//   * Per account, questions in the last 24 hours. Shares the month's budget
//     between accounts.
//   * Per IP and global, questions in the last hour. The per-IP one bounds one
//     visitor holding several accounts. The global one bounds how fast the
//     month's budget can be spent.
//
// None of them bounds total spend: Discord accounts are free and IPs rotate.
// The AI budgets do (cloud/src/ai-usage.ts): the monthly one is one pool
// shared with the screenshot and article classifiers and the momentum summary,
// and Explore ask's daily ceiling bounds what questions take from it in a day.
//
// When one refuses, only asking stops working; the builder does not spend
// these. The derivation is in cloud/wrangler.toml above the vars.
//
// The defaults only — read the effective values with askLimits().
export const PER_USER_QUERY_ASKS_PER_DAY = 30;
export const PER_IP_QUERY_ASKS_PER_HOUR = 60;
export const GLOBAL_QUERY_ASKS_PER_HOUR = 300;

function askLimits(env: QueryAskEnv): {
	perUserPerDay: number;
	perIpPerHour: number;
	globalPerHour: number;
} {
	return {
		perUserPerDay: ceilingFrom(
			env.PER_USER_QUERY_ASKS_PER_DAY,
			PER_USER_QUERY_ASKS_PER_DAY,
			"PER_USER_QUERY_ASKS_PER_DAY",
		),
		perIpPerHour: ceilingFrom(
			env.PER_IP_QUERY_ASKS_PER_HOUR,
			PER_IP_QUERY_ASKS_PER_HOUR,
			"PER_IP_QUERY_ASKS_PER_HOUR",
		),
		globalPerHour: ceilingFrom(
			env.GLOBAL_QUERY_ASKS_PER_HOUR,
			GLOBAL_QUERY_ASKS_PER_HOUR,
			"GLOBAL_QUERY_ASKS_PER_HOUR",
		),
	};
}

// A refused question. Each surface answers it in its own form: an error
// response with this status and code, or a message with this text.
export interface AskRefusal {
	status: number;
	code: string;
	message: string;
}

export const ASK_UNAVAILABLE: AskRefusal = {
	status: 503,
	code: "ASK_UNAVAILABLE",
	message: "Asking in plain language is unavailable right now",
};

// Who is asking. `ip` is null on the Discord path: every interaction arrives
// from Discord's servers, so a per-IP limit there would cap all members
// together. A null skips that limit and leaves the row's `ip_address` null.
export interface Asker {
	userId: string;
	ip: string | null;
	source: AskSource;
}

// What the checks that need no model call decided.
export type AskGate =
	| { kind: "refused"; refusal: AskRefusal }
	// Answered from the answer cache, with no model call and no charge.
	| { kind: "cached"; answer: CachedAnswer }
	// Passed every check. translateAsk makes the call.
	| { kind: "open"; cacheKey: string; today: string };

// The log fields that describe a question's outcome.
export function askOutcomeFields(outcome: AskOutcome): Record<string, unknown> {
	return {
		ask_outcome: outcome.kind,
		ask_attempts: outcome.attempts,
		ask_input_tokens: outcome.usage.reduce((n, u) => n + u.inputTokens, 0),
		ask_cached_input_tokens: outcome.usage.reduce(
			(n, u) => n + u.cachedInputTokens,
			0,
		),
		ask_output_tokens: outcome.usage.reduce((n, u) => n + u.outputTokens, 0),
	};
}

// The log fields that say why a question was unsupported and what was suggested
// in its place, for a fresh or a cached answer. The reason can carry a name
// the question typed, as the logged question can.
export function unsupportedFields(
	answer: Extract<CachedAnswer, { kind: "unsupported" }>,
): Record<string, unknown> {
	return {
		ask_unsupported_reason: answer.reason,
		ask_suggestions: answer.suggestions.map((s) => s.canonical),
	};
}

// The checks on a question that need no model call, cheapest refusal first:
// the off switch, the answer cache, the limits (askLimits). Every surface
// that takes a question runs them before translateAsk.
//
// The answer cache (ask-cache.ts) is read after the off switch and before the
// limits. A hit makes no model call, so it is not charged and a spent limit
// does not refuse it. The off switch still refuses a hit, because turning the
// feature off covers the answers it gave earlier.
export async function checkAsk(
	env: QueryAskEnv,
	question: string,
	asker: Asker,
): Promise<AskGate> {
	// The off switch. A read that throws refuses: a switch that fails open is
	// on exactly when somebody may be trying to turn it off.
	let switchedOff: boolean;
	try {
		switchedOff = (await env.SESSIONS_KV.get(ASK_DISABLED_KEY)) !== null;
	} catch (e) {
		logError("query_ask_switch_read_failed", e);
		return { kind: "refused", refusal: ASK_UNAVAILABLE };
	}
	if (switchedOff) {
		return {
			kind: "refused",
			refusal: {
				status: 503,
				code: "ASK_DISABLED",
				message: "Asking in plain language is switched off",
			},
		};
	}

	const today = new Date().toISOString().slice(0, 10);
	const cacheKey = await askCacheKey(question, today);
	const cached = await readCachedAnswer(env.SESSIONS_KV, cacheKey);
	setLogField("ask_cache", cached ? "hit" : "miss");
	if (cached) {
		setLogField("ask_outcome", cached.kind);
		return { kind: "cached", answer: cached };
	}

	const limits = askLimits(env);
	if (
		(await countQuestionsSince(
			env.EVENTS_DB,
			{ column: "user_id", value: asker.userId },
			"-24 hours",
		)) >= limits.perUserPerDay
	) {
		return {
			kind: "refused",
			refusal: {
				status: 429,
				code: "RATE_LIMIT_ASK_USER",
				message: `You've asked ${limits.perUserPerDay} questions in the last 24 hours — try again later`,
			},
		};
	}
	if (
		asker.ip &&
		(await countQuestionsSince(
			env.EVENTS_DB,
			{ column: "ip_address", value: asker.ip },
			"-1 hour",
		)) >= limits.perIpPerHour
	) {
		return {
			kind: "refused",
			refusal: {
				status: 429,
				code: "RATE_LIMIT_ASK_IP",
				message:
					"Too many questions from this network this hour — try again later",
			},
		};
	}
	if (
		(await countQuestionsSince(env.EVENTS_DB, null, "-1 hour")) >=
		limits.globalPerHour
	) {
		return {
			kind: "refused",
			refusal: {
				status: 429,
				code: "RATE_LIMIT_ASK_GLOBAL",
				message: "Asking in plain language is busy this hour — try again later",
			},
		};
	}
	return { kind: "open", cacheKey, today };
}

export type AskTranslation =
	{ ok: true; outcome: AskOutcome } | { ok: false; refusal: AskRefusal };

// The model call for a question that passed checkAsk, through the AI ledger
// (runMetered, cloud/src/ai-usage.ts): refused if the month's AI budget or
// Explore ask's daily ceiling is spent, reserved before its first call and
// settled after its last. A reservation that cannot be written refuses the
// question: the row is what the budget counts, so a question without one would
// be spend the budget never sees. The outcome is written to the answer cache.
export async function translateAsk(
	env: QueryAskEnv,
	question: string,
	asker: Asker,
	gate: { cacheKey: string; today: string },
): Promise<AskTranslation> {
	let metered: MeteredResult<AskOutcome>;
	try {
		metered = await runMetered(
			env,
			{
				feature: "ask",
				userId: asker.userId,
				ip: asker.ip,
				source: asker.source,
				reserved: RESERVED_QUESTION_USAGE,
			},
			async (ai) => {
				// The question text, verbatim. A deliberate exception to the
				// shape-only rule runQuery follows (issue #380): real questions
				// are what the eval's test set grows from, and the text can
				// carry a player's name, so it goes on an ask route's line and
				// on no other.
				setLogField("ask_question", question);
				const value = await askQuestion(question, {
					callModel: (inputs) =>
						ai.run(ASK_MODEL, inputs, {
							extraHeaders: { "x-session-affinity": ASK_SESSION_AFFINITY },
						}),
					loadRoster: (vocabulary) => ROSTER_LOADERS[vocabulary](env.SHARE_DB),
					today: gate.today,
				});
				return { value, usage: settledUsage(value.usage) };
			},
		);
	} catch (e) {
		// The reservation stands: a call that threw may still have been billed,
		// and its usage is not known.
		logError("query_ask_failed", e);
		return { ok: false, refusal: ASK_UNAVAILABLE };
	}
	if (!metered.ok) {
		switch (metered.refusal) {
			case "monthly_budget":
				return {
					ok: false,
					refusal: {
						status: 429,
						code: "RATE_LIMIT_ASK_BUDGET",
						message: "Asking in plain language is paused until next month",
					},
				};
			case "daily_budget":
				// No time named: the ceiling resets at midnight UTC, which is a
				// different hour for every reader.
				return {
					ok: false,
					refusal: {
						status: 429,
						code: "RATE_LIMIT_ASK_DAILY",
						message: "Asking in plain language is paused — try again later",
					},
				};
			case "ledger_unavailable":
				return { ok: false, refusal: ASK_UNAVAILABLE };
		}
	}
	await writeCachedAnswer(env.SESSIONS_KV, gate.cacheKey, metered.value);
	return { ok: true, outcome: metered.value };
}

function refusalResponse(
	refusal: AskRefusal,
	cors: Record<string, string>,
): Response {
	return errorResponse(refusal.message, refusal.status, cors, refusal.code);
}

// POST /v1/query/ask — translate a question in plain language into a selection
// (issue #380). Answers `{ selection }`, the canonical query string the client
// navigates to; GET /v1/query then answers it like any other question.
//
// Session required, as for GET /v1/query: the session gates who may spend a
// model call. Then the body, the checks that need no model call (checkAsk),
// and the metered call (translateAsk).
//
// Every refusal carries its own code, so the page can show one line under the
// input and leave the builder working. The off switch is a 503 with
// ASK_DISABLED, and a model or store that is down is a 503 with
// ASK_UNAVAILABLE. A spent limit is a 429 with RATE_LIMIT_ASK_*. An
// unsupported question is a 422 with ASK_UNSUPPORTED and the canonical query
// strings of up to MAX_SUGGESTIONS related selections, and a reply that failed
// its checks twice is a 422 with ASK_UNMATCHED.
export async function handleQueryAsk(
	request: Request,
	env: QueryAskEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);

	const session = await sessionFromRequest(env, request);
	if (!session) {
		return errorResponse("Authentication required", 401, cors, "UNAUTHORIZED");
	}

	const body = await parseJsonBody(request, AskQuestionSchema, cors);
	if (!body.ok) return body.response;
	const { question } = body.body;

	const asker: Asker = {
		userId: session.data.user_id,
		ip: getClientIp(request),
		source: "site",
	};
	const gate = await checkAsk(env, question, asker);
	if (gate.kind === "refused") return refusalResponse(gate.refusal, cors);
	if (gate.kind === "cached") {
		setLogField("ask_question", question);
		return answeredResponse(gate.answer, cors);
	}

	const translated = await translateAsk(env, question, asker, gate);
	if (!translated.ok) return refusalResponse(translated.refusal, cors);
	const { outcome } = translated;
	setLogFields(askOutcomeFields(outcome));
	if (outcome.kind === "failed") {
		return errorResponse(outcome.message, 422, cors, "ASK_UNMATCHED");
	}
	return answeredResponse(outcome, cors);
}

// A selection or an "unsupported" reply, fresh or from the cache.
function answeredResponse(
	answer: CachedAnswer,
	cors: Record<string, string>,
): Response {
	if (answer.kind === "selection") {
		logSelectionShape(answer.selection);
		return jsonResponse({ selection: answer.canonical }, 200, cors);
	}
	setLogFields(unsupportedFields(answer));
	return errorResponse(answer.reason, 422, cors, "ASK_UNSUPPORTED", {
		suggestions: answer.suggestions.map((s) => s.canonical),
	});
}
