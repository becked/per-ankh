// The Workers AI REST call the evals make. The Worker reaches the same models
// through its AI binding. A script has no binding, so it calls the REST API
// with an account ID and a token.

import type { AiPrices } from "../../cloud/src/ai-usage";

export interface WorkersAiCredentials {
	accountId: string;
	token: string;
}

// CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_AI_TOKEN, from the environment or the
// gitignored .env (the caller imports dotenv/config). `dryRunChecks` ends the
// error message: what the eval's --dry-run still checks without them.
export function workersAiCredentials(
	dryRunChecks: string,
): WorkersAiCredentials {
	return {
		accountId: requireEnv("CLOUDFLARE_ACCOUNT_ID", dryRunChecks),
		token: requireEnv("CLOUDFLARE_AI_TOKEN", dryRunChecks),
	};
}

function requireEnv(name: string, dryRunChecks: string): string {
	const v = process.env[name];
	if (v == null || v.trim() === "") {
		throw new Error(
			`${name} is not set. The eval needs CLOUDFLARE_ACCOUNT_ID and a ` +
				`CLOUDFLARE_AI_TOKEN with Workers AI Read and Edit, in the environment or ` +
				`in .env (gitignored). Use --dry-run to ${dryRunChecks} without either.`,
		);
	}
	return v.trim();
}

interface ApiEnvelope {
	success?: boolean;
	result?: unknown;
	errors?: { code?: number; message?: string }[];
}

export interface WorkersAiCall {
	// The full model ID, as the AI binding takes it.
	model: string;
	// Sent as JSON.
	body: unknown;
	// Starts every error message, to say which call failed.
	label: string;
	// The wait before each retry, so there is one more attempt than delays.
	retryDelaysMs: readonly number[];
	// Sent beside the auth and content-type headers.
	headers?: Record<string, string>;
	// Taken from before every attempt, retries included.
	bucket?: RateBucket;
	// Called after every attempt with the time from sending the request to
	// reading the whole response, and its HTTP status, or null for a request
	// that threw. A wait before a retry or on the bucket is not in `ms`.
	onAttempt?: (attempt: { ms: number; status: number | null }) => void;
}

/**
 * The client's copy of the account's rate limit: `capacity` requests at once,
 * refilling one every `refillMs`. take() waits until a request is free, so a
 * run sends no request the account would refuse. A 429 means something else
 * spent the account's requests, the Worker or another run, and refused()
 * empties the copy to match.
 */
export class RateBucket {
	private tokens: number;
	private updated = Date.now();
	// Callers wait in the order they asked.
	private queue: Promise<void> = Promise.resolve();

	constructor(
		private readonly capacity: number,
		private readonly refillMs: number,
	) {
		this.tokens = capacity;
	}

	private refill(): void {
		const now = Date.now();
		this.tokens = Math.min(
			this.capacity,
			this.tokens + (now - this.updated) / this.refillMs,
		);
		this.updated = now;
	}

	take(): Promise<void> {
		const turn = this.queue.then(async () => {
			this.refill();
			if (this.tokens < 1) {
				await new Promise((r) =>
					setTimeout(r, Math.ceil((1 - this.tokens) * this.refillMs)),
				);
				this.refill();
			}
			this.tokens -= 1;
		});
		this.queue = turn;
		return turn;
	}

	refused(): void {
		this.refill();
		this.tokens = 0;
	}
}

// Retry delays for a model on the account's per-minute rate limit: long
// enough for the limit to refill some calls.
export const RATE_LIMIT_RETRY_DELAYS_MS = [5000, 15000, 30000, 60000];

// What a call cost with every input token priced as uncached.
export function uncachedCostUsd(
	prices: AiPrices,
	inputTokens: number,
	outputTokens: number,
): number {
	return (inputTokens * prices.input + outputTokens * prices.output) / 1e6;
}

// One model call. Returns the envelope's `result` unread: the caller narrows
// it with the same reader the Worker uses on the binding's answer.
export async function runWorkersAi(
	credentials: WorkersAiCredentials,
	call: WorkersAiCall,
): Promise<unknown> {
	const url = `https://api.cloudflare.com/client/v4/accounts/${credentials.accountId}/ai/run/${call.model}`;
	let lastError = "";
	for (let attempt = 0; attempt <= call.retryDelaysMs.length; attempt++) {
		if (attempt > 0) {
			await new Promise((r) => setTimeout(r, call.retryDelaysMs[attempt - 1]));
		}
		await call.bucket?.take();
		const sent = Date.now();
		let res: Response;
		try {
			res = await fetch(url, {
				method: "POST",
				headers: {
					Authorization: `Bearer ${credentials.token}`,
					"Content-Type": "application/json",
					...call.headers,
				},
				body: JSON.stringify(call.body),
			});
		} catch (e) {
			call.onAttempt?.({ ms: Date.now() - sent, status: null });
			lastError = e instanceof Error ? e.message : String(e);
			continue;
		}
		const text = await res.text();
		call.onAttempt?.({ ms: Date.now() - sent, status: res.status });
		if (res.status === 429) call.bucket?.refused();
		// 429 and 5xx are worth another attempt. A 400 or a 403 is the request
		// or the token, and fails the same way every time.
		if (res.status === 429 || res.status >= 500) {
			lastError = `HTTP ${res.status}: ${text.slice(0, 300)}`;
			continue;
		}
		if (!res.ok) throw new Error(`${call.label}: HTTP ${res.status}: ${text}`);
		let envelope: ApiEnvelope;
		try {
			envelope = JSON.parse(text) as ApiEnvelope;
		} catch {
			throw new Error(
				`${call.label}: response was not JSON: ${text.slice(0, 300)}`,
			);
		}
		if (!envelope.success || envelope.result == null) {
			const msg = (envelope.errors ?? [])
				.map((e) => `${e.code ?? "?"} ${e.message ?? ""}`.trim())
				.join("; ");
			throw new Error(`${call.label}: ${msg || text.slice(0, 300)}`);
		}
		return envelope.result;
	}
	throw new Error(
		`${call.label}: giving up after ${call.retryDelaysMs.length + 1} attempts: ${lastError}`,
	);
}
