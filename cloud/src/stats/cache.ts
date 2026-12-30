// KV-backed bundle cache for the /stats endpoints.
//
// One key per (corpus, scope). Visitor and owner views of the same user
// corpus live under separate keys so a private-game upload doesn't leak
// to the public-scope cache. PARSER_VERSION (echoed by the Worker via
// KNOWN_PARSER_VERSIONS) is embedded in the key so a frontend that
// bumps parser naturally orphans every old entry instead of needing a
// purge step; BUNDLE_SCHEMA_VERSION is embedded beside it and does the
// same for a change to the bundle's own shape.
//
// Key shape:
//   stats:v{BUNDLE_SCHEMA_VERSION}-p{parser_version}:user:{user_id}:{viewerScope}:{scope}
//   stats:v{BUNDLE_SCHEMA_VERSION}-p{parser_version}:tournament:{tournament_id}:{updated_at}
//   stats:v{BUNDLE_SCHEMA_VERSION}-p{parser_version}:global:{slice}:{nations}:{period}
//
// Each corpus stores two payloads: the chart bundle at the key above, and the
// records at that same key with a ":records" segment appended. They are built
// together (one pass over the corpus) and stored apart, because the records
// are ~60-70 KB gzipped on top of a 154 KB bundle and most requests don't need
// them. The payload segment goes last rather than beside the version
// so the two suffixes stay disjoint — getStaleGlobalCached matches on a key's
// tail, and a marker in front of `global:` would have the bundle's walk find a
// records entry. Everything ahead of it is shared, so both payloads expire on
// the same TTL, drift on the same version bumps, and are caught by the one
// prefix walk in invalidateStatsCache.
//
// We reuse the existing SESSIONS_KV binding (no new infra) — the
// `stats:` prefix keeps these distinct from `session:` and `oauth:`
// keys.

import { logError } from "../log";
import type { SessionEnv } from "../session";
import type {
	GlobalPeriod,
	GlobalSlice,
	UserScope,
	UserStatsScope,
} from "./types";

// What each version of the bundle shape changed. This table *is* the version:
// BUNDLE_SCHEMA_VERSION below is its highest key, so a bump can't happen
// without saying what changed, and the two can't drift apart.
//
// Bumping is equivalent to a global cache flush — every read becomes a miss
// and recomputes. Bump when the ChartBundle shape itself changes: dropping a
// field, or adding one. Adding counts because entries live for 24h, so without
// a bump a frontend deployed behind the Worker would read a cached bundle that
// predates the field and blow up on it (the bundle types declare every field
// required, so consumers dereference them directly). A data-only change — a
// chart drawn from fields the bundle already carries — needs no bump.
//
// Versions 1-3 never shipped; the constant was introduced at 4.
const BUNDLE_SCHEMA_CHANGELOG: Record<number, string> = {
	4: "initial cached bundle shape",
	5: "winner/loser split on the yield curves (yieldCurves.outcome)",
	6: "starting-leader archetype + trait win rates",
	7: "per-wonder build rate, builder win rate, and build-turn distribution",
	8: "capital family class win rate, plus avg_share / share_samples / slot_counts on familyByNation (per-class city footprint and founding order)",
	9: "favorite_day_of_week dropped (no consumer — the profile card reads its own copy from GET /v1/users/:user_id), and save_dates moved from ChartBundleCore to the user-only ChartBundle: only the profile Overview calendar renders it, and it was the one field whose size grew with the corpus rather than with the turn axis",
	10: "familyKeeps — per-family-class keep rate against the pool's chance baseline, overall and per nation",
	11: "records moved to their own entry — per yield series, the top seats on each of seven boards (peak, end-of-game, and the T20/T40/T60/T80/T100 checkpoints), for both the rate and the cumulative column. Folded into the pass that already builds the bands, so no new query, but stored and served separately (the ':records' payload segment above) because only the Records tab reads them",
	12: "gdp — a per-turn GDP series on yieldCurves and a GDP record board, from the game_player_turn columns migration 0048 adds. A new key inside an existing Record rather than a new declared field, so nothing dereferences it blind, but a bundle cached before the deploy would draw an empty GDP chart on the Yields tab for up to a TTL. A flush is cheaper than that",
	13: "turnLength — the corpus's game-length distribution (min/p25/median/mean/p75/max plus a 20-turn histogram) over its distinct games, for the Game length tab. No new query: the turn count already rides the base join, and summary.avg_total_turns is now turnLength.mean rather than a second sum over the same rows. A declared field the panel dereferences, so a pre-field bundle would read undefined",
	14: "leaderArchetypes — the archetype distribution over EVERY leader, counted and cut into three turn bands by the turn each took the throne, from the leader_reigns child table migration 0056 adds. The starting-archetype chart it sits beside covers 214 of the local corpus's 742 human-seat leaders, which is why the one chart read as a portrait of the whole game. A declared field the Leaders panel dereferences for its turn-band switch, so a bundle cached before the deploy would throw rather than draw an empty band",
	15: "turnOrder — the focal seats of decided games tallied by where they sat in the turn order (first / in between / last), cut by composition and turn style, with wins split by victory type, from the player_summaries.turn_position and games.turn_style columns migration 0061 adds. The columns ride the base join and the tally reuses the decided-games read the yield bands already make. Composition is three new reads per bundle, one per COMPOSITION_GAME_IDS_SQL fragment (loadCompositions). A declared field the Turn order panel dereferences, so a pre-field bundle would read undefined",
	16: "wonderStats: added first_games / first_rate / first_low / first_high (how often a wonder is built before another of its culture level) and win_low / win_high, and removed rate, which nothing reads. eligible now counts games instead of seats. The Wonders panel reads the new fields, so an older cached bundle would break it",
	17: "techPicks: how often each tech card is taken when it is in a focal player's hand, from the tech_draws child table migration 0072 adds. One new chunked query. The Tech tab's Tech picks panel reads the field, so an older cached bundle would break it",
	18: "promotionPicks: how many of the focal players' units of each class have each promotion, from the promotion_picks child table migration 0073 adds. One new chunked query. The Units tab reads the field, so an older cached bundle would break it",
	19: "unitsBuilt: how many focal seats trained each common military unit once they had its tech, from the player_units_produced child table migration 0057 adds. One new chunked query. The Units tab reads the field, so an older cached bundle would break it",
};

export const BUNDLE_SCHEMA_VERSION = Math.max(
	...Object.keys(BUNDLE_SCHEMA_CHANGELOG).map(Number),
);

export interface StatsCacheEnv extends SessionEnv {
	// SESSIONS_KV is the existing KV binding; this module reuses it
	// under the stats: prefix.
}

// The cache key covers both corpora. For the user corpus the game-type filter
// (scope) is part of the key because each value selects a different SQL slice.
// For the tournament corpus, tournaments.updated_at is embedded: it's bumped on
// every tournament mutation (bumpTournamentUpdatedAt), so a mutation drifts the
// key, the next read recomputes, and the orphaned entry dies by TTL — the same
// expiry-by-drift the parser-version segment relies on (no explicit invalidate).
export type StatsCacheKey =
	| {
			kind: "user";
			user_id: string;
			// Identity visibility (self/public) — distinct from `scope`,
			// which is the user-chosen slice.
			viewerScope: UserStatsScope;
			scope: UserScope;
			parser_version: string;
	  }
	| {
			kind: "tournament";
			tournament_id: string;
			// tournaments.updated_at — drifts on every mutation (see above).
			updated_at: string;
			parser_version: string;
	  }
	| {
			kind: "global";
			// Composition slice of the public corpus (games-scope.ts). No
			// viewerScope: is_public = 1 is the whole visibility rule, so every
			// viewer reads the same bytes.
			slice: GlobalSlice;
			// Nations the selection is faceted on; empty is the whole slice.
			// Normalized when stringified, so a selection has one spelling
			// however the caller ordered it — which is what keeps widening the
			// facet to multi-select a UI change rather than a key migration.
			nations: string[];
			// Recency window, by token rather than by resolved date — see
			// periodCutoff in games-scope.ts for why the date is not in here.
			period: GlobalPeriod;
			parser_version: string;
	  };

// Everything after a global key's version segment. Its own function because
// getStaleGlobalCached matches on it across parser versions: written under one
// spelling and looked for under another, serve-stale would never find anything.
function globalKeySuffix(
	key: Extract<StatsCacheKey, { kind: "global" }>,
): string {
	const nations = [...new Set(key.nations)].sort().join(",");
	return `global:${key.slice}:${nations}:${key.period}`;
}

// Which of a corpus's two payloads an entry holds. Defaulting to the bundle
// keeps every existing caller reading what it always read; the records path is
// the one that says so.
export type StatsPayload = "bundle" | "records";

function payloadSuffix(payload: StatsPayload): string {
	return payload === "records" ? ":records" : "";
}

export function cacheKeyToString(
	key: StatsCacheKey,
	payload: StatsPayload = "bundle",
): string {
	const v = `v${BUNDLE_SCHEMA_VERSION}-p${key.parser_version}`;
	const tail = payloadSuffix(payload);
	if (key.kind === "tournament") {
		return `stats:${v}:tournament:${key.tournament_id}:${key.updated_at}${tail}`;
	}
	if (key.kind === "global") {
		// The empty nation set leaves a trailing colon, so the unfaceted slice
		// can't be a prefix of a faceted one — what the suffix match relies on.
		return `stats:${v}:${globalKeySuffix(key)}${tail}`;
	}
	// The `:user:{id}:` anchor stays early so the prefix walk in
	// invalidateStatsCache matches every viewerScope × scope variant — both
	// payloads with it.
	return `stats:${v}:user:${key.user_id}:${key.viewerScope}:${key.scope}${tail}`;
}

// Generic over the cached bundle shape: the user corpus caches a ChartBundle,
// the tournament corpus a ChartBundleCore. The cache is opaque JSON either way.
export async function getCached<T>(
	env: StatsCacheEnv,
	key: StatsCacheKey,
	payload: StatsPayload = "bundle",
): Promise<T | null> {
	const raw = await env.SESSIONS_KV.get(cacheKeyToString(key, payload));
	if (!raw) return null;
	try {
		return JSON.parse(raw) as T;
	} catch {
		// Stale or corrupted JSON — fall back to recompute by returning
		// null. The bad entry will be overwritten on next put.
		return null;
	}
}

// Serve-stale, for the global bundles only (global-stats design §12).
//
// The key carries two version segments and exactly one of them is safe to
// reach across. A parser_version bump orphans every entry without changing the
// bundle's shape, so the previous entry is merely stale and a consumer on the
// current shape reads it fine. A BUNDLE_SCHEMA_VERSION bump does change the
// shape, and this module's whole contract is that consumers dereference fields
// directly — so the walk pins the schema in its prefix and leaves only the
// parser open. Treating the two segments alike is what makes serve-stale look
// unavailable here.
//
// Only the global corpus wants it. A user or tournament bundle covers one
// library or one event and recomputes on the request that missed it; a global
// bundle is up to 96 queries over the whole public corpus, which is what makes
// last night's copy worth a list walk. The caller is the one that missed on
// `key`, and is expected to start the recompute itself (ctx.waitUntil) so the
// stale response never waits on it.
export async function getStaleGlobalCached<T>(
	env: StatsCacheEnv,
	key: Extract<StatsCacheKey, { kind: "global" }>,
	payload: StatsPayload = "bundle",
): Promise<T | null> {
	const prefix = `stats:v${BUNDLE_SCHEMA_VERSION}-p`;
	const suffix = `:${globalKeySuffix(key)}${payloadSuffix(payload)}`;

	// Every entry carries putCached's 24h TTL, so the greatest expiration is
	// the most recently written — the freshest of the stale, when the parser
	// has moved more than once inside a TTL. Key order would not do: parser
	// versions are semver, where "2.9.0" sorts after "2.15.0".
	let best: { name: string; expiration: number } | null = null;
	let cursor: string | undefined;
	do {
		const res = await env.SESSIONS_KV.list({ prefix, cursor });
		for (const k of res.keys) {
			if (!k.name.endsWith(suffix)) continue;
			const expiration = k.expiration ?? 0;
			if (best === null || expiration > best.expiration) {
				best = { name: k.name, expiration };
			}
		}
		cursor = res.list_complete ? undefined : res.cursor;
	} while (cursor);

	if (best === null) return null;
	const raw = await env.SESSIONS_KV.get(best.name);
	// Expired between the list and the read, or written by a build that
	// crashed mid-JSON — either way the caller recomputes, same as a miss.
	if (!raw) return null;
	try {
		return JSON.parse(raw) as T;
	} catch {
		return null;
	}
}

export async function putCached<T>(
	env: StatsCacheEnv,
	key: StatsCacheKey,
	bundle: T,
	payload: StatsPayload = "bundle",
): Promise<void> {
	// 24h TTL. Explicit invalidation (KV delete) handles the common
	// mutation cases; the TTL is the safety net for bugs in the
	// invalidation chain.
	await env.SESSIONS_KV.put(
		cacheKeyToString(key, payload),
		JSON.stringify(bundle),
		{ expirationTtl: 24 * 60 * 60 },
	);
}

// Writes both payloads of one build behind ctx.waitUntil, for a request path
// that already holds the body it is about to send. The response does not wait
// for the writes.
//
// A failed write is logged and does not fail the response. The next request
// that misses the key rebuilds it. allSettled rather than Promise.all: an early
// rejection would settle the waitUntil promise while the other write is still
// running, and the runtime may then cancel that write. Each failure also gets
// its own log line.
//
// A user or tournament line carries no corpus id. Its request_id joins it to
// the access line, whose path names the user or the tournament. A global
// selection is in the query string, and the access line logs the pathname
// only. So a global line carries the selection itself, in the slice, nation
// and period fields global_stats_refresh_failed uses.
export function deferPutCached(
	env: StatsCacheEnv,
	key: StatsCacheKey,
	built: { bundle: unknown; records: unknown },
	ctx: ExecutionContext,
): void {
	const writes: [StatsPayload, unknown][] = [
		["bundle", built.bundle],
		["records", built.records],
	];
	const selection =
		key.kind === "global"
			? {
					slice: key.slice,
					nation: key.nations.join(","),
					period: key.period,
				}
			: {};
	ctx.waitUntil(
		Promise.allSettled(
			writes.map(([payload, value]) => putCached(env, key, value, payload)),
		).then((results) => {
			results.forEach((r, i) => {
				if (r.status === "rejected") {
					logError("stats_cache_write_failed", r.reason, {
						kind: key.kind,
						payload: writes[i][0],
						...selection,
					});
				}
			});
		}),
	);
}

// Invalidate cached entries — one user's, or every corpus's.
//
// `user` nukes every viewerScope (self/public) × scope-selection variant for
// that user: invalidation paths can't reliably predict which slice changed,
// and the recompute cost is low.
//
// `all` is for a writer that moves rows any corpus might be counting. A
// reindexed game sits in its owner's bundle, in the bundle of whatever
// tournament linked it, and in every global slice that counts it — and none of
// those keys drift on a re-derivation at the same parser version, because the
// tournament segment is `tournaments.updated_at` (a tournament mutation, which
// a reindex is not) and the global keys carry no per-game segment at all. The
// walk is already paginating the whole prefix, so matching every key costs
// nothing over working out which corpora to spare. One thing is given up: the
// global serve-stale entries go with the rest, so the next /stats read rebuilds
// on the request rather than answering from a previous parser version.
//
// We list keys by prefix so we don't have to enumerate every variant
// manually (and so new scope values Just Work).
//
// A failed delete does not reject this call. It is retried on ctx.waitUntil
// (retryStatsCacheDeletes). Workers KV accepts about one write per second to a
// key, and a delete counts as one. A bulk upload runs three uploads at once.
// Two of them finishing within a second both delete the same user's keys, and
// the second delete gets a 429. That 429 means this delete did not happen. If
// the write it collided with was a rebuild that read D1 before this caller's
// commit, the bundle lacks this caller's change for its full TTL, which is what
// the retry prevents. The first pass stays on the response path, so a caller
// that reads its own stats straight after usually finds the bundle gone.
export async function invalidateStatsCache(
	env: StatsCacheEnv,
	target: { kind: "user"; user_id: string } | { kind: "all" },
	ctx: ExecutionContext,
): Promise<void> {
	// Both payloads: the records entry is the bundle's key with ":records"
	// appended, so it carries the same anchor as its bundle and this walk
	// catches it without knowing it exists.
	const prefix = `stats:v${BUNDLE_SCHEMA_VERSION}-p`;
	const matches =
		target.kind === "all"
			? () => true
			: (name: string) => name.includes(`:user:${target.user_id}:`);

	// Walk the prefix; KV list paginates implicitly via cursor. Volume
	// here is tiny (one entry per corpus) so we don't worry about cursor
	// loops in practice.
	const failed: string[] = [];
	let cursor: string | undefined;
	do {
		const res = await env.SESSIONS_KV.list({ prefix, cursor });
		const names = res.keys.map((k) => k.name).filter(matches);
		failed.push(...(await deleteKeys(env, names)).failed);
		cursor = res.list_complete ? undefined : res.cursor;
	} while (cursor);

	if (failed.length > 0) ctx.waitUntil(retryStatsCacheDeletes(env, failed));
}

// Waits before each retry of the deletes invalidateStatsCache's first pass
// could not make. The first wait clears KV's one-write-per-second limit on the
// key. The later ones cover a bulk upload that is still deleting the same keys
// when the earlier retry runs.
const DELETE_RETRY_DELAYS_MS = [1000, 2000, 4000];

async function retryStatsCacheDeletes(
	env: StatsCacheEnv,
	keys: string[],
): Promise<void> {
	let pending = keys;
	let lastError: unknown = null;
	for (const delayMs of DELETE_RETRY_DELAYS_MS) {
		await new Promise((resolve) => setTimeout(resolve, delayMs));
		const attempt = await deleteKeys(env, pending);
		pending = attempt.failed;
		lastError = attempt.lastError;
		if (pending.length === 0) return;
	}
	logError("stats_cache_delete_failed", lastError, {
		key_count: pending.length,
	});
}

// Deletes every key in parallel and reports the ones that failed, rather than
// rejecting on the first failure the way Promise.all would.
async function deleteKeys(
	env: StatsCacheEnv,
	keys: string[],
): Promise<{ failed: string[]; lastError: unknown }> {
	const results = await Promise.allSettled(
		keys.map((k) => env.SESSIONS_KV.delete(k)),
	);
	const failed: string[] = [];
	let lastError: unknown = null;
	results.forEach((r, i) => {
		if (r.status === "rejected") {
			failed.push(keys[i]);
			lastError = r.reason;
		}
	});
	return { failed, lastError };
}
