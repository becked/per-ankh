import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	BUNDLE_SCHEMA_VERSION,
	cacheKeyToString,
	invalidateStatsCache,
	type StatsCacheEnv,
} from "./cache";
import type { GlobalPeriod, GlobalSlice } from "./types";

const EGYPT = "NATION_EGYPT";
const ROME = "NATION_ROME";

const PARSER = "2.15.0";

const globalKey = (
	nations: string[],
	slice: GlobalSlice = "duel",
	period: GlobalPeriod = "all",
) =>
	({
		kind: "global",
		slice,
		nations,
		period,
		parser_version: PARSER,
	}) as const;

describe("the global cache key", () => {
	it("carries both version segments the other corpora key on", () => {
		// The schema version is what a serve-stale walk pins and the parser
		// version is what it reaches across, so the two have to be here and in
		// this order for §12's rule to be expressible at all.
		expect(cacheKeyToString(globalKey([]))).toBe(
			`stats:v${BUNDLE_SCHEMA_VERSION}-p${PARSER}:global:duel::all`,
		);
	});

	it("gives one selection one spelling however it was ordered", () => {
		// The resolver takes a set so multi-select stays a UI change rather than
		// a key migration. That only holds if the key normalizes too — otherwise
		// one selection caches under as many keys as it has orderings.
		expect(cacheKeyToString(globalKey([ROME, EGYPT]))).toBe(
			cacheKeyToString(globalKey([EGYPT, ROME, EGYPT])),
		);
	});

	it("keeps a faceted selection out of its own slice's suffix", () => {
		// getStaleGlobalCached matches candidates by suffix. The empty nation
		// set leaves the trailing colon that makes the two distinguishable; drop
		// it and a Rome bundle answers a lookup for the whole slice.
		expect(
			cacheKeyToString(globalKey([ROME])).endsWith(":global:duel::all"),
		).toBe(false);
	});

	it("keeps one nation out of another's suffix", () => {
		// Same match, the multi-select case: ",NATION_ROME" must not read as
		// the Rome selection.
		expect(
			cacheKeyToString(globalKey([EGYPT, ROME])).endsWith(
				":global:duel:NATION_ROME:all",
			),
		).toBe(false);
	});

	it("separates the slices", () => {
		expect(cacheKeyToString(globalKey([], "all"))).not.toBe(
			cacheKeyToString(globalKey([], "duel")),
		);
	});

	it("separates the recency windows", () => {
		// The window changes which games are in the corpus, so it changes what
		// the bundle is OF — two windows sharing a key would serve one as the
		// other for up to a day.
		expect(cacheKeyToString(globalKey([], "duel", "6m"))).not.toBe(
			cacheKeyToString(globalKey([], "duel", "12m")),
		);
	});

	it("keeps one window out of another's suffix", () => {
		// The same suffix match the nation cases guard: "12m" must not read as
		// a lookup for "2m", nor "all" for a longer token ending in it.
		const six = cacheKeyToString(globalKey([], "duel", "6m"));
		expect(six.endsWith(":global:duel::12m")).toBe(false);
		expect(six.endsWith(":global:duel::all")).toBe(false);
	});
});

describe("invalidateStatsCache", () => {
	const prefix = `stats:v${BUNDLE_SCHEMA_VERSION}-p2.31.0`;
	const mine = `${prefix}:user:u1:self:all`;
	const myRecords = `${mine}:records`;
	const theirs = `${prefix}:user:u2:self:all`;

	// A KV whose deletes reject with KV's 429 for the first `failures` calls on
	// a key, then succeed.
	function fakeEnv(failures: Record<string, number>): {
		env: StatsCacheEnv;
		store: Set<string>;
		deletes: string[];
	} {
		const store = new Set([mine, myRecords, theirs]);
		const deletes: string[] = [];
		const left = { ...failures };
		const env = {
			SESSIONS_KV: {
				list: ({ prefix: p }: { prefix: string }) =>
					Promise.resolve({
						keys: [...store]
							.filter((k) => k.startsWith(p))
							.map((name) => ({ name })),
						list_complete: true,
					}),
				delete: (k: string) => {
					deletes.push(k);
					if ((left[k] ?? 0) > 0) {
						left[k] -= 1;
						return Promise.reject(
							new Error("KV DELETE failed: 429 Too Many Requests"),
						);
					}
					store.delete(k);
					return Promise.resolve();
				},
			},
		} as unknown as StatsCacheEnv;
		return { env, store, deletes };
	}

	// Collects what the retry hands to waitUntil, so a test can await it.
	function fakeCtx(): {
		ctx: ExecutionContext;
		settled: () => Promise<unknown>;
	} {
		const pending: Promise<unknown>[] = [];
		const ctx = {
			waitUntil: (p: Promise<unknown>) => {
				pending.push(p);
			},
		} as unknown as ExecutionContext;
		return { ctx, settled: () => Promise.all(pending) };
	}

	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	it("resolves when a delete fails, and retries it in the background", async () => {
		const { env, store } = fakeEnv({ [mine]: 1 });
		const { ctx, settled } = fakeCtx();

		await invalidateStatsCache(env, { kind: "user", user_id: "u1" }, ctx);
		// The first pass made the deletes it could and left the other user's key.
		expect([...store].sort()).toEqual([mine, theirs].sort());

		await vi.runAllTimersAsync();
		await settled();
		expect([...store]).toEqual([theirs]);
	});

	it("schedules nothing when every delete succeeds", async () => {
		const { env, store } = fakeEnv({});
		const { ctx } = fakeCtx();
		const waitUntil = vi.spyOn(ctx, "waitUntil");

		await invalidateStatsCache(env, { kind: "user", user_id: "u1" }, ctx);
		expect([...store]).toEqual([theirs]);
		expect(waitUntil).not.toHaveBeenCalled();
	});

	it("logs once and stops after the last retry", async () => {
		const { env, store, deletes } = fakeEnv({ [mine]: Infinity });
		const { ctx, settled } = fakeCtx();
		const log = vi.spyOn(console, "log").mockImplementation(() => {});

		await invalidateStatsCache(env, { kind: "user", user_id: "u1" }, ctx);
		await vi.runAllTimersAsync();
		await settled();

		// One first-pass attempt plus three retries.
		expect(deletes.filter((k) => k === mine)).toHaveLength(4);
		expect(store.has(mine)).toBe(true);
		const lines = log.mock.calls.map(
			(c) => JSON.parse(String(c[0])) as Record<string, unknown>,
		);
		const failed = lines.filter((l) => l.event === "stats_cache_delete_failed");
		expect(failed).toHaveLength(1);
		expect(failed[0]).toMatchObject({
			key_count: 1,
			error_message: "KV DELETE failed: 429 Too Many Requests",
		});
	});
});
