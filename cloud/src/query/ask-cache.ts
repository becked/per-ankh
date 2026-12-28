// The answer cache for Explore questions, in SESSIONS_KV. Every surface that
// takes a question shares it, such as POST /v1/query/ask.
//
// A question asked again on the same day is answered from here, with no model
// call, so it counts against none of the ask limits. The key is a hash of the
// first request the question would send: the model, the prompt, the tool, the
// effort, the temperature, today's date and the question. A deploy that
// changes any of them, or the date changing, makes a new key, so every hit
// was answered by the same request the current code would send. The question
// is folded first (normalizeText: case and runs of whitespace), so "Who built
// the Pyramids?" and "who built  the pyramids?" share an entry.
//
// What is stored:
//   * A selection. It names accounts and tournaments by ID. A name can still
//     resolve differently once the roster grows, when it matched only part of
//     a roster name (matchRosterName). If "bob" matched only "Bobby" and an
//     account named "Bob" joins later that day, a fresh call picks "Bob" and
//     the cache keeps answering "Bobby" until the date changes.
//   * An "unsupported" reply to the first call, with its suggestions. The
//     refusal itself depends on no roster. A suggestion does: one dropped
//     because its name matched nobody stays dropped until the date changes.
// What is not:
//   * An "unsupported" reply after a retry, and a failure. Both can follow a
//     name that matched nobody. That player can upload a game later in the
//     day, and a stored refusal would keep refusing them.
//   * An "unsupported" reply that lost a suggestion to a failed roster read.
//
// The checks on a reply (checkAnswer) are not in the key. A change to them
// that would change an outcome bumps ASK_CACHE_VERSION. Without the bump, the
// TTL limits the stale answers to one day.
//
// A read or a write that throws is logged and counts as a miss. The cache
// saves model calls, and the limits bound those calls without it.

import { logError } from "../log";
import { sha256Hex } from "../util";
import {
	ASK_MODEL,
	ASK_REASONING_EFFORT,
	ASK_TEMPERATURE,
	askMessages,
	buildAskInputs,
	normalizeText,
	type AskOutcome,
	type CheckedSelection,
} from "./ask";
import { parseSelection } from "./select";

// Bump when the checks change an outcome, or when the stored shape changes.
// Old keys are orphaned and expire.
const ASK_CACHE_VERSION = 2;

// Beside ASK_DISABLED_KEY (`query_ask:disabled`) in the same namespace.
// `./per-ankh admin cache` lists and clears every version under the root.
export const ASK_CACHE_KEY_ROOT = "query_ask:answer:";
const KEY_PREFIX = `${ASK_CACHE_KEY_ROOT}v${ASK_CACHE_VERSION}:`;

// One day, because the date is in the key: an entry gets no hits after the
// date changes.
const TTL_SECONDS = 24 * 60 * 60;

export type CachedAnswer =
	| ({ kind: "selection" } & CheckedSelection)
	| { kind: "unsupported"; reason: string; suggestions: CheckedSelection[] };

// What is written. A selection is stored as its canonical string and parsed
// again on a hit, which is the check every hand-built URL gets.
type StoredAnswer =
	| { kind: "selection"; canonical: string }
	| { kind: "unsupported"; reason: string; suggestions: string[] };

function readStored(canonical: string): CheckedSelection | null {
	const parsed = parseSelection(new URLSearchParams(canonical));
	return parsed.ok ? { selection: parsed.selection, canonical } : null;
}

export async function askCacheKey(
	question: string,
	today: string,
): Promise<string> {
	const request = buildAskInputs(
		askMessages(normalizeText(question), today),
		ASK_REASONING_EFFORT,
		ASK_TEMPERATURE,
	);
	const bytes = new TextEncoder().encode(JSON.stringify([ASK_MODEL, request]));
	return KEY_PREFIX + (await sha256Hex(bytes));
}

export async function readCachedAnswer(
	kv: KVNamespace,
	key: string,
): Promise<CachedAnswer | null> {
	let stored: StoredAnswer | null;
	try {
		stored = await kv.get<StoredAnswer>(key, "json");
	} catch (e) {
		logError("query_ask_cache_read_failed", e);
		return null;
	}
	if (stored?.kind === "unsupported" && typeof stored.reason === "string") {
		return {
			kind: "unsupported",
			reason: stored.reason,
			suggestions: stored.suggestions.flatMap((s) => readStored(s) ?? []),
		};
	}
	if (stored?.kind === "selection" && typeof stored.canonical === "string") {
		const read = readStored(stored.canonical);
		return read && { kind: "selection", ...read };
	}
	return null;
}

export async function writeCachedAnswer(
	kv: KVNamespace,
	key: string,
	outcome: AskOutcome,
): Promise<void> {
	let stored: StoredAnswer;
	if (outcome.kind === "selection") {
		stored = { kind: "selection", canonical: outcome.canonical };
	} else if (
		outcome.kind === "unsupported" &&
		outcome.attempts === 1 &&
		!outcome.rosterFailed
	) {
		stored = {
			kind: "unsupported",
			reason: outcome.reason,
			suggestions: outcome.suggestions.map((s) => s.canonical),
		};
	} else {
		return;
	}
	try {
		await kv.put(key, JSON.stringify(stored), { expirationTtl: TTL_SECONDS });
	} catch (e) {
		logError("query_ask_cache_write_failed", e);
	}
}
