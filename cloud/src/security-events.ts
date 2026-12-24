// Security-event tee for Skiff (issue #71).
//
// Skiff is external, read-only triage tooling that drains one D1 row per
// security-relevant request over the D1 REST API, cursoring on the AUTOINCREMENT
// `id`. The `route` column holds matched ROUTE PATTERNS only, never raw paths;
// mapping patterns to anything else happens on Skiff's side.
//
// The tee hangs off the fetch envelope right after emitAccessLog (index.ts),
// reading the request-scoped log context for route/request_id. It writes to a
// DEDICATED D1 (SECURITY_DB), not SHARE_DB, so a probe flood can't contend with
// live app queries on D1's single-threaded-per-database engine. The write is
// deferred via ctx.waitUntil and fully wrapped: a throw here can never alter or
// fail the response.

import { getLogContext, logError } from "./log";
import { isTrustedFrontend } from "./util";

export interface SecurityEventsEnv {
	SECURITY_DB: D1Database;
}

// The classification vocabulary. Skiff doesn't key on specific values (the
// reason rides through as data), but the set is fixed so a typo surfaces in
// review. Order here is documentation only — precedence lives in
// resolveSecurityEvent.
export const SECURITY_REASONS = [
	"signup", // new account created — handler-set (setSecurityReason), not derivable here
	"terms_gate", // screenshot upload terms not yet accepted — handler-set, see below
	"guild_gate", // sign-in by a non-member of the Old World Discord — handler-set, see below
	"dev_login_probe", // any request to /v1/auth/dev/login
	"rate_limited", // status 429
	"server_error", // status 5xx
	"admin_probe", // status 404 under /v1/admin/*
	"auth_fail", // status 401 or 403
] as const;

// `terms_gate` is the same "not derivable here" case as `signup`, from the
// other direction. The screenshot upload, article image upload and article publish
// endpoints answer 403 TERMS_NOT_ACCEPTED until an account has accepted the
// current rules (cloud/src/terms.ts), which the status rule below would
// classify as `auth_fail` — and it fires on every account's first upload and
// after every rules change, so the Skiff drain would carry one authentication
// failure per author. It is a false positive by construction: that 403 is the
// designed first step of the upload flow. The handler tags it instead of the
// status rule being bent, because moving the status would change the
// documented API and exempting the code would put a handler-specific
// carve-out inside a classifier whose whole rule is that status decides.
//
// `guild_gate` is the same case on the sign-in callback: a Discord user who is
// not in the Old World server gets 403 NOT_GUILD_MEMBER (issue #486). That is
// the designed answer for a non-member, not a failed authentication, so
// handleDiscordCallback (cloud/src/auth.ts) tags it.
export type SecurityReason = (typeof SECURITY_REASONS)[number];

function isSecurityReason(value: string): value is SecurityReason {
	return (SECURITY_REASONS as readonly string[]).includes(value);
}

// The subset of the log context resolveSecurityEvent needs, lifted to a plain
// struct so the function stays pure (no AsyncLocalStorage) and unit-testable.
export interface SecurityEventInput {
	method: string;
	path: string;
	route: string | null;
	securityReason: string | null;
}

export interface ResolvedSecurityEvent {
	reason: SecurityReason;
	// Always a pattern, never a raw path.
	route: string;
	// Truncated raw path, when the pattern alone can't say what failed: an
	// unmatched request, whose pattern is synthesized, or a 5xx. Null otherwise.
	// Goes into meta.raw_path for triage.
	rawPath: string | null;
}

const RAW_PATH_MAX = 128;

// Coarse pattern for an unmatched probe (ctx.route is null). We never store the
// raw path in `route`; the exact probed path travels in meta.raw_path instead.
function synthPattern(reason: SecurityReason, method: string): string {
	switch (reason) {
		case "admin_probe":
			return `${method} /v1/admin/*`;
		case "dev_login_probe":
			return `${method} /v1/auth/dev/login`;
		default:
			// auth_fail / server_error / rate_limited normally come from matched
			// handlers (route set), so this is a defensive fallback only.
			return `${method} <unmatched>`;
	}
}

function build(
	reason: SecurityReason,
	input: SecurityEventInput,
	status: number,
): ResolvedSecurityEvent {
	const rawPath = input.path.slice(0, RAW_PATH_MAX);
	if (input.route) {
		return {
			reason,
			route: input.route,
			rawPath: status >= 500 ? rawPath : null,
		};
	}
	return { reason, route: synthPattern(reason, input.method), rawPath };
}

// Classify a finished request. Returns null for requests that aren't security-
// relevant (no row emitted). One reason per request — precedence is:
//
//   1. handler-set reason (signup) — can't be inferred from status+route
//   2. route-scoped, "any status" (dev_login_probe)
//   3. status-scoped (rate_limited 429, server_error 5xx, admin_probe 404,
//      auth_fail 401/403) — mutually exclusive by status code
//
// Route-scoped must precede status-scoped so a 429/403/5xx on those routes is
// attributed to the route, not the status (Skiff carries `status` separately,
// so a 403 on /v1/auth/dev/login still reads as 403/dev_login_probe).
export function resolveSecurityEvent(
	input: SecurityEventInput,
	status: number,
): ResolvedSecurityEvent | null {
	const { path, securityReason } = input;

	if (securityReason && isSecurityReason(securityReason)) {
		return build(securityReason, input, status);
	}

	if (path === "/v1/auth/dev/login")
		return build("dev_login_probe", input, status);

	if (status === 429) return build("rate_limited", input, status);
	if (status >= 500) return build("server_error", input, status);
	if (status === 404 && path.startsWith("/v1/admin/")) {
		return build("admin_probe", input, status);
	}
	if (status === 401 || status === 403)
		return build("auth_fail", input, status);

	return null;
}

async function insertSecurityEvent(
	db: D1Database,
	row: {
		ts: string;
		route: string;
		status: number;
		reason: string;
		actorIp: string | null;
		requestId: string;
		meta: string | null;
	},
): Promise<void> {
	await db
		.prepare(
			`INSERT INTO security_events (ts, route, status, reason, actor_ip, request_id, meta)
			 VALUES (?, ?, ?, ?, ?, ?, ?)`,
		)
		.bind(
			row.ts,
			row.route,
			row.status,
			row.reason,
			row.actorIp,
			row.requestId,
			row.meta,
		)
		.run();
}

// Emit a security_events row for the just-finished request, if it matches the
// vocabulary. Called from the fetch envelope after emitAccessLog. Never throws,
// never blocks: the synchronous classification is wrapped in try/catch and the
// D1 write is deferred via ctx.waitUntil with its own .catch. A failure here
// (including a missing table or unavailable DB) is logged and dropped — the
// response is already built and unaffected.
export function emitSecurityEvent(
	request: Request,
	response: Response,
	env: SecurityEventsEnv,
	ctx: ExecutionContext,
): void {
	try {
		const log = getLogContext();
		if (!log) return;

		const resolved = resolveSecurityEvent(
			{
				method: log.method,
				path: log.path,
				route: log.route,
				securityReason: log.security_reason,
			},
			response.status,
		);
		if (!resolved) return;

		// Trust CF-Connecting-IP when the request traversed the edge (CF-RAY
		// present) or proved it came from our SSR Worker — mirrors getClientIp's
		// distrust rule, but without its duplicate cf_ray_missing warn since the
		// access log already emitted one. On a server-rendered request that
		// address is the visitor's: adoptTrustedFrontend swapped it in before
		// dispatch, so a security event names the person and not our egress.
		const actorIp =
			log.cf_ray || isTrustedFrontend(request)
				? request.headers.get("CF-Connecting-IP")
				: null;

		// The request's error code rides along for every reason, so a row can
		// tell a handler's coded 5xx (SAVE_UNREADABLE) from an unhandled throw
		// on the same route: the safety-net 500 is built without errorResponse,
		// so it carries none. Codes are a fixed vocabulary set in code, never
		// request data. Skiff stores `meta` as opaque text inside its raw row, so
		// a new key changes nothing there.
		const metaFields: { raw_path?: string; error_code?: string } = {};
		if (resolved.rawPath) metaFields.raw_path = resolved.rawPath;
		if (log.error_code) metaFields.error_code = log.error_code;
		const meta =
			Object.keys(metaFields).length > 0 ? JSON.stringify(metaFields) : null;

		ctx.waitUntil(
			insertSecurityEvent(env.SECURITY_DB, {
				ts: new Date().toISOString(),
				route: resolved.route,
				status: response.status,
				reason: resolved.reason,
				actorIp,
				requestId: log.request_id,
				meta,
			}).catch((err) =>
				logError("security_event_emit_failed", err, {
					reason: resolved.reason,
				}),
			),
		);
	} catch (err) {
		// The tee must never affect the response. Swallow everything.
		logError("security_event_tee_error", err);
	}
}
