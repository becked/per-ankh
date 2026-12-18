// Discord OAuth 2.0 (authorization code + PKCE) + session lifecycle.
//
// Flow (spec §5):
//   POST /v1/auth/discord/start
//     Worker generates state + PKCE verifier, stores under `oauth:<key>` in
//     KV (5min TTL), returns authorize_url + sets oauth_pending cookie.
//
//   POST /v1/auth/discord/callback
//     SvelteKit page passes back code + state. Worker validates state
//     matches the KV entry referenced by the cookie (single-use), exchanges
//     code for token, fetches user, checks Old World Discord membership when
//     the gate is configured (discord-guild.ts), upserts D1 user row, creates
//     session.
//
//   GET  /v1/auth/me        → return current user info (401 if no session)
//   POST /v1/auth/logout    → delete session + clear cookie

import { nanoid } from "nanoid";
import * as v from "valibot";
import { UserSettingsSchema } from "./schemas/user";
import {
	base64UrlEncode,
	cloudCorsHeaders,
	errorResponse,
	getClientIp,
	isAllowedRedirectUri,
	isoInstantSql,
	isSecureRequest,
	jsonResponse,
	parseAllowedOrigins,
	parseCookies,
	timingSafeEqual,
} from "./util";
import {
	clearSessionCookie,
	createSession,
	deleteSession,
	sessionCookie,
	sessionFromRequest,
} from "./session";
import type { SessionEnv } from "./session";
import { assignDerivedUserSlug, displayNameSql } from "./identity";
import { logError, setSecurityReason } from "./log";
import type { QueryableD1, EventsEnv } from "./d1";
import {
	guildGateConfig,
	lookupGuildMembership,
	type GuildGateEnv,
} from "./discord-guild";

export interface AuthEnv extends SessionEnv, EventsEnv, GuildGateEnv {
	SHARE_DB: QueryableD1;
	ALLOWED_ORIGINS: string;
	DISCORD_CLIENT_ID: string;
	DISCORD_CLIENT_SECRET: string;
	// Dev-only login bypass. Truthy ONLY in cloud/.dev.vars (gitignored,
	// local-only); prod never sets it. Gates handleDevLogin — see there — and
	// the dev screenshot image route (screenshots/dev-images.ts), which needs
	// the same "this is a developer's machine" signal.
	DEV_LOGIN?: string;
}

const DISCORD_AUTHORIZE_URL = "https://discord.com/api/oauth2/authorize";
const DISCORD_TOKEN_URL = "https://discord.com/api/oauth2/token";
const DISCORD_USER_URL = "https://discord.com/api/users/@me";
// No `guilds`/`guilds.members.read`: the consent screen lists only
// username/avatar/banner + email. The Old World Discord membership check reads
// the server with the application's bot token instead (discord-guild.ts).
const OAUTH_SCOPE = "identify email";
const OAUTH_PENDING_COOKIE = "oauth_pending";
const OAUTH_PENDING_TTL_SECONDS = 300; // 5 minutes

interface OAuthPending {
	state: string;
	code_verifier: string;
	redirect_uri: string;
	// Internal post-login redirect target (e.g. "/games/abc"). Always a
	// same-origin path; validated by safeNext before storage.
	next: string;
}

const DEFAULT_NEXT = "/";

// Server-side mirror of src/lib/utils/safe-next.ts. Anything that isn't a
// relative same-origin path collapses to /, neutralizing open-redirect
// attempts via `?next=...`.
function safeNext(raw: unknown): string {
	if (typeof raw !== "string" || !raw) return DEFAULT_NEXT;
	let decoded: string;
	try {
		decoded = decodeURIComponent(raw);
	} catch {
		return DEFAULT_NEXT;
	}
	if (!decoded.startsWith("/")) return DEFAULT_NEXT;
	if (decoded.startsWith("//")) return DEFAULT_NEXT;
	if (decoded.includes("\\")) return DEFAULT_NEXT;
	return decoded;
}

interface DiscordTokenResponse {
	access_token: string;
	token_type: string;
	expires_in: number;
	refresh_token?: string;
	scope: string;
}

interface DiscordUser {
	id: string;
	username: string;
	global_name: string | null;
	avatar: string | null;
	email?: string | null;
	verified?: boolean;
}

interface UserRow {
	user_id: string;
	discord_id: string;
	display_name: string;
	avatar_hash: string | null;
	// Profile URL (/u/<slug>) — derived from the display name at first login,
	// then the user's to rename or unset, and NULL whenever neither happened.
	// Every query typed as a UserRow must project it, including the two upserts
	// below, which spell their columns out in RETURNING.
	slug: string | null;
}

// ------------------------------------------------------------------
// Helpers
// ------------------------------------------------------------------

function oauthKey(id: string): string {
	return `oauth:${id}`;
}

// Build the public avatar URL from the stored hash. Default avatar
// (animated_id >> 22) % 6 used when the user has no custom avatar.
// Spec §5 step 12.
export function buildAvatarUrl(
	discordId: string,
	avatarHash: string | null,
): string {
	if (avatarHash) {
		const ext = avatarHash.startsWith("a_") ? "gif" : "png";
		return `https://cdn.discordapp.com/avatars/${discordId}/${avatarHash}.${ext}`;
	}
	// Default avatar uses (snowflake >> 22) % 6 in the "new username system"
	// (post-2023). Pre-2023 used discriminator % 5; we follow current docs.
	const idBig = BigInt(discordId);
	const index = Number((idBig >> 22n) % 6n);
	return `https://cdn.discordapp.com/embed/avatars/${index}.png`;
}

// Claim any unclaimed tournament slots that belong to this user. Called from
// every authenticated entry point — the OAuth callback AND /v1/auth/me — so a
// player substituted into a slot while already logged in is linked on their
// next app load, without needing to re-authenticate. `discordUsername` must be
// the lowercased Discord handle (both call sites pass the canonical session
// value). Two-step lookup:
//   1. discord_id-pinned slots from prior claims (Discord usernames are
//      mutable; the snowflake ID isn't). Updates user_id only.
//   2. Unclaimed slots matched by discord_username (case-insensitive: both
//      stored and queried lowercase). Pins discord_id for future logins so a
//      later username change doesn't break the claim.
// Only targets active (non-complete) tournaments. Fire-and-forget — a failure
// is degraded state (the user can still discover the tournament via My
// Tournaments), so it never blocks the caller.
async function claimTournamentSlots(
	db: QueryableD1,
	userId: string,
	discordId: string,
	discordUsername: string,
): Promise<void> {
	try {
		await db.batch([
			db
				.prepare(
					`UPDATE tournament_slots SET user_id = ?
				 WHERE discord_id = ? AND user_id IS NULL
				   AND tournament_id IN (SELECT tournament_id FROM tournaments WHERE status != 'complete')`,
				)
				.bind(userId, discordId),
			db
				.prepare(
					`UPDATE tournament_slots SET user_id = ?, discord_id = ?
				 WHERE discord_username = ? AND user_id IS NULL AND discord_id IS NULL
				   AND tournament_id IN (SELECT tournament_id FROM tournaments WHERE status != 'complete')`,
				)
				.bind(userId, discordId, discordUsername),
		]);
	} catch (e) {
		logError("tournament_slot_claim_failed", e, { user_id: userId });
	}
}

// Generate a PKCE pair: a high-entropy random verifier and its
// SHA-256 challenge, both base64url with no padding (RFC 7636).
async function generatePkce(): Promise<{
	verifier: string;
	challenge: string;
}> {
	const verifierBytes = new Uint8Array(32);
	crypto.getRandomValues(verifierBytes);
	const verifier = base64UrlEncode(verifierBytes);
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(verifier),
	);
	const challenge = base64UrlEncode(digest);
	return { verifier, challenge };
}

function generateState(): string {
	const bytes = new Uint8Array(32);
	crypto.getRandomValues(bytes);
	return base64UrlEncode(bytes);
}

function readJsonBody<T>(request: Request): Promise<T> {
	return request.json() as Promise<T>;
}

// ------------------------------------------------------------------
// Handlers
// ------------------------------------------------------------------

export async function handleDiscordStart(
	request: Request,
	env: AuthEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);

	let body: {
		redirect_uri?: string;
		next?: string;
	};
	try {
		body = await readJsonBody<{
			redirect_uri?: string;
			next?: string;
		}>(request);
	} catch {
		return errorResponse("Invalid JSON body", 400, cors, "INVALID_BODY");
	}

	const redirectUri = body.redirect_uri;
	if (!redirectUri || typeof redirectUri !== "string") {
		return errorResponse(
			"redirect_uri required",
			400,
			cors,
			"MISSING_REDIRECT_URI",
		);
	}
	// Defense in depth: only forward redirect_uris we own to Discord, rather
	// than trusting the client and relying solely on Discord's registered-URI
	// allowlist. Derived from ALLOWED_ORIGINS — the callback path is fixed.
	if (
		!isAllowedRedirectUri(redirectUri, parseAllowedOrigins(env.ALLOWED_ORIGINS))
	) {
		return errorResponse(
			"redirect_uri not allowed",
			400,
			cors,
			"INVALID_REDIRECT_URI",
		);
	}
	const next = safeNext(body.next);

	const state = generateState();
	const { verifier, challenge } = await generatePkce();
	const kvId = nanoid(21);

	const pending: OAuthPending = {
		state,
		code_verifier: verifier,
		redirect_uri: redirectUri,
		next,
	};
	await env.SESSIONS_KV.put(oauthKey(kvId), JSON.stringify(pending), {
		expirationTtl: OAUTH_PENDING_TTL_SECONDS,
	});

	const authorizeUrl = new URL(DISCORD_AUTHORIZE_URL);
	authorizeUrl.searchParams.set("client_id", env.DISCORD_CLIENT_ID);
	authorizeUrl.searchParams.set("redirect_uri", redirectUri);
	authorizeUrl.searchParams.set("response_type", "code");
	authorizeUrl.searchParams.set("scope", OAUTH_SCOPE);
	authorizeUrl.searchParams.set("state", state);
	authorizeUrl.searchParams.set("code_challenge", challenge);
	authorizeUrl.searchParams.set("code_challenge_method", "S256");
	// Skip the consent screen for returning users who have already authorized
	// the app. First-time users still see it; Discord ignores prompt=none when
	// no prior grant exists.
	authorizeUrl.searchParams.set("prompt", "none");

	const isHttps = new URL(request.url).protocol === "https:";
	const cookieParts = [
		`${OAUTH_PENDING_COOKIE}=${kvId}`,
		"HttpOnly",
		"SameSite=Lax",
		"Path=/",
		`Max-Age=${OAUTH_PENDING_TTL_SECONDS}`,
	];
	if (isHttps) cookieParts.push("Secure");

	return new Response(
		JSON.stringify({ authorize_url: authorizeUrl.toString() }),
		{
			status: 200,
			headers: {
				"Content-Type": "application/json",
				"Set-Cookie": cookieParts.join("; "),
				...cors,
			},
		},
	);
}

export async function handleDiscordCallback(
	request: Request,
	env: AuthEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);

	let body: { code?: string; state?: string; redirect_uri?: string };
	try {
		body = await readJsonBody(request);
	} catch {
		return errorResponse("Invalid JSON body", 400, cors, "INVALID_BODY");
	}

	const { code, state, redirect_uri: redirectUri } = body;
	if (!code || !state || !redirectUri) {
		return errorResponse(
			"code, state, and redirect_uri required",
			400,
			cors,
			"MISSING_FIELDS",
		);
	}

	const cookies = parseCookies(request.headers.get("Cookie"));
	const pendingId = cookies[OAUTH_PENDING_COOKIE];
	if (!pendingId) {
		return errorResponse(
			"Missing oauth_pending cookie",
			400,
			cors,
			"MISSING_PENDING",
		);
	}

	// Read + delete the pending entry (single-use) regardless of validation
	// outcome, so a leaked code can't be reused. KV has no atomic
	// compare-and-delete, so two parallel callbacks with the same
	// oauth_pending cookie can both pass state validation here; the race
	// is gated downstream by Discord rejecting the second `code` exchange
	// (Discord enforces single-use authorization codes), so at most one
	// session is ever issued. If we ever swap auth providers, revisit.
	const pendingRaw = await env.SESSIONS_KV.get(oauthKey(pendingId));
	await env.SESSIONS_KV.delete(oauthKey(pendingId));
	if (!pendingRaw) {
		return errorResponse(
			"Pending OAuth state expired or unknown",
			400,
			cors,
			"PENDING_NOT_FOUND",
		);
	}
	let pending: OAuthPending;
	try {
		pending = JSON.parse(pendingRaw) as OAuthPending;
	} catch {
		return errorResponse("Corrupt pending state", 500, cors, "CORRUPT_PENDING");
	}

	if (!timingSafeEqual(pending.state, state)) {
		return errorResponse("State mismatch", 400, cors, "STATE_MISMATCH");
	}
	if (pending.redirect_uri !== redirectUri) {
		return errorResponse(
			"redirect_uri mismatch",
			400,
			cors,
			"REDIRECT_URI_MISMATCH",
		);
	}

	// Exchange code for access token.
	const tokenForm = new URLSearchParams();
	tokenForm.set("grant_type", "authorization_code");
	tokenForm.set("code", code);
	tokenForm.set("redirect_uri", redirectUri);
	tokenForm.set("client_id", env.DISCORD_CLIENT_ID);
	tokenForm.set("client_secret", env.DISCORD_CLIENT_SECRET);
	tokenForm.set("code_verifier", pending.code_verifier);

	const tokenRes = await fetch(DISCORD_TOKEN_URL, {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded" },
		body: tokenForm.toString(),
	});
	if (!tokenRes.ok) {
		const detail = await tokenRes.text().catch(() => "");
		logError("discord_token_exchange_failed", null, {
			discord_status: tokenRes.status,
			discord_detail: detail.slice(0, 500),
		});
		return errorResponse(
			"Discord token exchange failed",
			502,
			cors,
			"TOKEN_EXCHANGE_FAILED",
		);
	}
	const tokenData = (await tokenRes.json()) as DiscordTokenResponse;
	if (!tokenData.access_token) {
		return errorResponse(
			"Discord did not return access_token",
			502,
			cors,
			"NO_ACCESS_TOKEN",
		);
	}

	// Fetch user profile.
	const userRes = await fetch(DISCORD_USER_URL, {
		headers: { Authorization: `Bearer ${tokenData.access_token}` },
	});
	if (!userRes.ok) {
		const detail = await userRes.text().catch(() => "");
		logError("discord_user_fetch_failed", null, {
			discord_status: userRes.status,
			discord_detail: detail.slice(0, 500),
		});
		return errorResponse(
			"Discord user fetch failed",
			502,
			cors,
			"USER_FETCH_FAILED",
		);
	}
	const discordUser = (await userRes.json()) as DiscordUser;
	if (!discordUser.id) {
		return errorResponse(
			"Discord returned no user id",
			502,
			cors,
			"NO_USER_ID",
		);
	}

	// Old World Discord membership (issue #486). Checked on every sign-in and
	// before the upsert, so a refused visitor leaves no users row. An existing
	// account is kept, and its open sessions run to their fixed expiry.
	const guildGate = guildGateConfig(env);
	if (guildGate) {
		const membership = await lookupGuildMembership(guildGate, discordUser.id);
		if (membership.kind === "not_member") {
			// The designed answer for a non-member, not an authentication
			// failure, so it is not teed as `auth_fail` (docs/security-events.md).
			setSecurityReason("guild_gate");
			return errorResponse(
				"Per-Ankh is open to members of the Old World Discord server",
				403,
				cors,
				"NOT_GUILD_MEMBER",
			);
		}
		if (membership.kind === "failed") {
			// A missing bot (10004), a bad token (401), a rate limit (429) or a
			// Discord outage. None of them says anything about the user.
			logError("discord_guild_check_failed", null, {
				discord_status: membership.status,
				discord_code: membership.code,
			});
			return errorResponse(
				"Could not check Old World Discord membership. Try again.",
				502,
				cors,
				"GUILD_CHECK_FAILED",
			);
		}
	}

	const discordUsername = discordUser.username.toLowerCase();

	const displayName = discordUser.global_name ?? discordUser.username;
	const email = discordUser.email ?? null;
	const emailVerified = discordUser.verified ?? null;

	// Upsert user. ON CONFLICT keyed on discord_id (UNIQUE).
	// New rows get a fresh nanoid; existing rows keep theirs. discord_username
	// (lowercased handle, distinct from display_name which may be global_name)
	// is refreshed on every login — Discord handles are mutable and the
	// /v1/users/search autocomplete + slot-prelink path both need the current
	// canonical value. Existing slot links are pinned by discord_id, so a
	// username refresh here doesn't disturb prior claims.
	const newUserId = nanoid(21);
	const upsert = await env.SHARE_DB.prepare(
		`INSERT INTO users (user_id, discord_id, display_name, discord_username,
		                    avatar_hash, email, email_verified, last_login_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
		 ON CONFLICT(discord_id) DO UPDATE SET
		   display_name = excluded.display_name,
		   discord_username = excluded.discord_username,
		   avatar_hash = excluded.avatar_hash,
		   email = excluded.email,
		   email_verified = excluded.email_verified,
		   last_login_at = datetime('now')
		 -- alias (operator override) wins over the Discord display_name; bare
		 -- column names because RETURNING can't be table-qualified. slug is
		 -- never written by this statement — a returning login must not disturb
		 -- a name its owner renamed or unset — but it's returned so the callback
		 -- payload carries it, and so the first-login branch below can see that
		 -- the row has none yet.
		 RETURNING user_id, discord_id, COALESCE(alias, display_name) AS display_name, avatar_hash, slug`,
	)
		.bind(
			newUserId,
			discordUser.id,
			displayName,
			discordUsername,
			discordUser.avatar,
			email,
			emailVerified === null ? null : emailVerified ? 1 : 0,
		)
		.first<UserRow>();

	if (!upsert) {
		return errorResponse(
			"User upsert returned no row",
			500,
			cors,
			"UPSERT_FAILED",
		);
	}

	// Tag a security event when this login CREATED a new account. The minted
	// nanoid survives only on INSERT; an existing user keeps their user_id via
	// ON CONFLICT, so equality here ⟺ first-ever signup. Signup has no invite
	// gate (only the Old World Discord membership check above, when configured),
	// so new-account volume is the abuse signal Skiff watches.
	// See cloud/src/security-events.ts and issue #71.
	//
	// That same equality is the first-login gate the derived profile URL hangs
	// on: assignment belongs to the INSERT and never to the update path, or an
	// unset slug would come back on the next login. Null for the row's whole
	// life until then, so the assignment result IS the current value.
	let slug = upsert.slug;
	if (upsert.user_id === newUserId) {
		setSecurityReason("signup");
		slug = await assignDerivedUserSlug(
			env.SHARE_DB,
			upsert.user_id,
			upsert.display_name,
		);
	}

	// Idempotent Personal-collection seed. First login inserts; subsequent
	// logins are no-ops via the (user_id, name) UNIQUE constraint. Done
	// before createSession so any page rendered post-login already has the
	// default collection available.
	await env.SHARE_DB.prepare(
		`INSERT OR IGNORE INTO collections (user_id, name, is_default) VALUES (?, 'Personal', 1)`,
	)
		.bind(upsert.user_id)
		.run();

	// Tournament beta-allowlist pin. Operators can pre-grant create access by
	// discord_id before a user first signs in (see
	// `./per-ankh admin tournament beta-grant`). On login we fill in the
	// user_id so the request-time check (isTournamentBeta in
	// tournament/authz.ts) can use the fast PK lookup. Mirrors the slot-
	// claim pattern below. Fire-and-forget — failure just means the user
	// has to re-login before they can create tournaments.
	try {
		await env.SHARE_DB.prepare(
			`UPDATE tournament_beta_users SET user_id = ?
			 WHERE discord_id = ? AND user_id IS NULL`,
		)
			.bind(upsert.user_id, discordUser.id)
			.run();
	} catch (e) {
		logError("tournament_beta_pin_failed", e, { user_id: upsert.user_id });
	}

	// Tournament-slot claim. The admin pre-fills tournament_slots with
	// expected discord_usernames; logging in claims any unclaimed slot
	// matching this user. See claimTournamentSlots for the lookup. Also runs
	// in /v1/auth/me, so an already-logged-in substitute doesn't have to
	// re-authenticate to be linked.
	await claimTournamentSlots(
		env.SHARE_DB,
		upsert.user_id,
		discordUser.id,
		discordUsername,
	);

	const sessionToken = await createSession(
		env,
		upsert.user_id,
		discordUsername,
	);

	// Audit log. Fire-and-forget — a logging hiccup mustn't fail an
	// otherwise successful login. First-vs-returning is derivable
	// offline from users.created_at vs last_login_at.
	try {
		await env.EVENTS_DB.prepare(
			`INSERT INTO events (event_type, user_id, ip_address)
			 VALUES ('login', ?, ?)`,
		)
			.bind(upsert.user_id, getClientIp(request))
			.run();
	} catch (e) {
		logError("audit_event_log_failed", e, { event_type: "login" });
	}

	const headers = new Headers({
		"Content-Type": "application/json",
		...cors,
	});
	headers.append("Set-Cookie", sessionCookie(env, sessionToken, request));
	// Also clear the now-consumed pending cookie.
	const isHttps = new URL(request.url).protocol === "https:";
	const clearPending = [
		`${OAUTH_PENDING_COOKIE}=`,
		"HttpOnly",
		"SameSite=Lax",
		"Path=/",
		"Max-Age=0",
	];
	if (isHttps) clearPending.push("Secure");
	headers.append("Set-Cookie", clearPending.join("; "));

	// `next` is server-validated; the frontend can goto it directly. Re-run
	// safeNext as belt-and-suspenders in case an older OAuthPending shape
	// from before this field was introduced lacks it.
	const postLoginNext = safeNext(pending.next);

	return new Response(
		JSON.stringify({
			user_id: upsert.user_id,
			discord_id: upsert.discord_id,
			display_name: upsert.display_name,
			avatar_url: buildAvatarUrl(upsert.discord_id, upsert.avatar_hash),
			slug,
			next: postLoginNext,
		}),
		{ status: 200, headers },
	);
}

// ----------------------------------------------------------------------
// GET /v1/auth/dev/login — local-only login bypass.
//
// Skips the Discord OAuth dance entirely: fabricates (or refreshes) a users
// row from an explicit discord_id + username, runs the same post-login work
// the real callback does (Personal-collection seed, beta pin, slot claim,
// session mint), sets the session cookie, and 302-redirects to the SvelteKit
// dev origin so a plain browser navigation lands logged in. Lets us test
// account-specific flows (substitution claims, account switching, re-login)
// without round-tripping through Discord each time.
//
// HARD-GATED to dev: returns 404 unless DEV_LOGIN is set (present only in
// cloud/.dev.vars, never in prod) AND the request is non-HTTPS (prod is always
// HTTPS, dev is HTTP). Either guard alone keeps it dark in prod; both together
// are belt-and-suspenders.
//
// Usage (paste in the browser address bar with the dev server running):
//   http://localhost:8787/v1/auth/dev/login?discord_id=123&username=siontific
//   (optionally &display_name=Siontific&next=/tournaments/test-run)
// ----------------------------------------------------------------------

const DevLoginQuerySchema = v.object({
	discord_id: v.pipe(
		v.string(),
		v.trim(),
		v.regex(/^[0-9]{1,20}$/, "discord_id must be a numeric snowflake"),
	),
	username: v.pipe(
		v.string(),
		v.trim(),
		v.toLowerCase(),
		v.minLength(1),
		v.maxLength(32),
	),
	// Optional human-facing name; defaults to the handle. Mirrors Discord's
	// global_name (which the real flow falls back to username for).
	display_name: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(64))),
});

export async function handleDevLogin(
	request: Request,
	env: AuthEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	// Dark in prod: no flag, or HTTPS.
	if (!env.DEV_LOGIN || isSecureRequest(request)) {
		return errorResponse("Not found", 404, cors, "NOT_FOUND");
	}

	const url = new URL(request.url);
	const parsed = v.safeParse(DevLoginQuerySchema, {
		discord_id: url.searchParams.get("discord_id") ?? undefined,
		username: url.searchParams.get("username") ?? undefined,
		display_name: url.searchParams.get("display_name") ?? undefined,
	});
	if (!parsed.success) {
		return errorResponse(
			`Invalid query: ${parsed.issues[0]?.message ?? "unknown"}`,
			400,
			cors,
			"VALIDATION_ERROR",
		);
	}
	const { discord_id, username } = parsed.output;
	const displayName = parsed.output.display_name || username;

	// Same upsert shape as the real callback (avatar/email NULL — dev has no
	// Discord profile to read; ON CONFLICT leaves an existing user's avatar/
	// email untouched).
	const newUserId = nanoid(21);
	const upsert = await env.SHARE_DB.prepare(
		`INSERT INTO users (user_id, discord_id, display_name, discord_username,
		                    avatar_hash, email, email_verified, last_login_at)
		 VALUES (?, ?, ?, ?, NULL, NULL, NULL, datetime('now'))
		 ON CONFLICT(discord_id) DO UPDATE SET
		   display_name = excluded.display_name,
		   discord_username = excluded.discord_username,
		   last_login_at = datetime('now')
		 -- alias (operator override) wins over the Discord display_name; bare
		 -- column names because RETURNING can't be table-qualified. slug rides
		 -- along for the same reason as the real callback: never written by this
		 -- statement, but part of the UserRow shape this projects into.
		 RETURNING user_id, discord_id, COALESCE(alias, display_name) AS display_name, avatar_hash, slug`,
	)
		.bind(newUserId, discord_id, displayName, username)
		.first<UserRow>();
	if (!upsert) {
		return errorResponse(
			"User upsert returned no row",
			500,
			cors,
			"UPSERT_FAILED",
		);
	}

	// Derived profile URL on the first login only, same rule and same
	// first-login test as the real callback — a dev user has to be able to
	// reproduce what a real signup produces, including a name that slugifies to
	// nothing. This flow redirects rather than returning a payload, so the
	// assigned value is read back by /v1/auth/me like any other.
	if (upsert.user_id === newUserId) {
		await assignDerivedUserSlug(
			env.SHARE_DB,
			upsert.user_id,
			upsert.display_name,
		);
	}

	// Personal-collection seed (idempotent), mirroring the real callback.
	await env.SHARE_DB.prepare(
		`INSERT OR IGNORE INTO collections (user_id, name, is_default) VALUES (?, 'Personal', 1)`,
	)
		.bind(upsert.user_id)
		.run();

	// Auto-add the dev user to the tournament create-allowlist so they can
	// create tournaments without an operator grant (the point of this bypass;
	// the rest of the tournament surface is public). Unlike the real callback
	// — which only PINS an operator-created row — this inserts one.
	await env.SHARE_DB.prepare(
		`INSERT INTO tournament_beta_users (discord_id, user_id, note)
		 VALUES (?, ?, 'dev-login')
		 ON CONFLICT(discord_id) DO UPDATE SET user_id = excluded.user_id`,
	)
		.bind(discord_id, upsert.user_id)
		.run();

	await claimTournamentSlots(
		env.SHARE_DB,
		upsert.user_id,
		discord_id,
		username,
	);

	const sessionToken = await createSession(env, upsert.user_id, username);

	// Redirect to the SvelteKit dev origin (NOT this API origin) so the browser
	// lands on the app. Pick the localhost entry from ALLOWED_ORIGINS.
	const frontendOrigin =
		parseAllowedOrigins(env.ALLOWED_ORIGINS).find((o) =>
			o.startsWith("http://localhost"),
		) ?? "http://localhost:1420";
	const next = safeNext(url.searchParams.get("next"));

	const headers = new Headers(cors);
	headers.append("Set-Cookie", sessionCookie(env, sessionToken, request));
	headers.set("Location", `${frontendOrigin}${next}`);
	return new Response(null, { status: 302, headers });
}

export async function handleMe(
	request: Request,
	env: AuthEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);

	const session = await sessionFromRequest(env, request);
	if (!session) {
		return errorResponse("Unauthorized", 401, cors, "UNAUTHORIZED");
	}

	// `terms_accepted_at` is written as D1's datetime('now') text,
	// which the Date parser reads as local time and shifts by the runtime's
	// offset — the reason `cooldownMessage` (users.ts) reassembles the same
	// column shape by hand. Normalised in SQL instead, because what the client
	// helpers document taking is an ISO instant; isoInstantSql (util.ts) holds
	// the shape and the full reasoning.
	const row = await env.SHARE_DB.prepare(
		`SELECT user_id, discord_id, ${displayNameSql("users")} AS display_name, avatar_hash, slug, default_game_public, stream_url, open_to_matches, timezone, ${isoInstantSql("terms_accepted_at")} AS terms_accepted_at FROM users WHERE user_id = ?`,
	)
		.bind(session.data.user_id)
		.first<
			UserRow & {
				default_game_public: number;
				stream_url: string | null;
				open_to_matches: number;
				timezone: string | null;
				terms_accepted_at: string | null;
			}
		>();

	if (!row) {
		// Session points at a deleted user — clean up and 401.
		await deleteSession(env, session.token);
		return errorResponse("Unauthorized", 401, cors, "UNAUTHORIZED");
	}

	// Claim any tournament slots an admin substituted this user into since
	// their last login. The OAuth-callback claim only fires on re-auth; running
	// it here too means an already-logged-in player is linked on their next app
	// load. Fire-and-forget inside the helper; cheap indexed UPDATEs.
	//
	// is_beta gates the create-tournament button on the frontend (allowlisted
	// users only). Not load-bearing for authz — the worker re-checks create
	// on the server.
	//
	// The two run concurrently: both need only the users row above, and
	// neither reads the other's output, so the sequence they used to run in
	// cost this handler an extra cross-region round trip for nothing.
	// Promise.all rather than db.batch() deliberately — batch() is
	// transactional, so a claim failure would take the beta read down with
	// it, and claimTournamentSlots swallows its own errors precisely so a
	// claim hiccup can't break /v1/auth/me. Deferring the claim to waitUntil
	// is also not an option: +layout.ts calls getMyTournaments right after
	// this, and that handler reads exactly what the claim writes.
	const [, beta] = await Promise.all([
		claimTournamentSlots(
			env.SHARE_DB,
			row.user_id,
			row.discord_id,
			session.data.discord_username,
		),
		env.SHARE_DB.prepare(
			"SELECT 1 AS ok FROM tournament_beta_users WHERE user_id = ? LIMIT 1",
		)
			.bind(row.user_id)
			.first<{ ok: number }>(),
	]);

	// is_admin gates the /admin/* SvelteKit routes. Not load-bearing for
	// authz either — every admin endpoint re-checks via isSiteAdmin.
	//
	// Compared inline rather than through isSiteAdmin(): that helper selects
	// discord_id for a user_id, and this handler already holds that exact
	// value on `row` from the query above — calling it here was a second
	// round trip for a column in hand. ADMIN_DISCORD_ID reaches us on
	// SessionEnv, which AuthEnv extends. Boolean() mirrors the helper's own
	// guard, so an unset secret still makes nobody an admin.
	const admin =
		Boolean(env.ADMIN_DISCORD_ID) && row.discord_id === env.ADMIN_DISCORD_ID;

	return jsonResponse(
		{
			user_id: row.user_id,
			discord_id: row.discord_id,
			display_name: row.display_name,
			// The lowercased Discord handle from the session — same value the
			// tournament slot row carries. Surfacing it on the auth/me payload
			// lets the SignupModal reassure the player "you'll appear as
			// @username", matching what the slot list shows.
			discord_username: session.data.discord_username,
			avatar_url: buildAvatarUrl(row.discord_id, row.avatar_hash),
			// Claimed profile URL, null until the user claims one. Carried on
			// the session payload the app already loads, so the account page's
			// claim card can render the current state without its own fetch.
			slug: row.slug,
			is_beta: beta !== null,
			is_admin: admin,
			// Per-user default visibility for new uploads. Stored as 0/1 in
			// D1; surfaced as a boolean so the account page can render the
			// toggle without re-fetching.
			default_game_public: row.default_game_public === 1,
			// Casting stream link (twitch/youtube). Auto-attached when this user
			// takes the streamer slot on a match part; the cast button reads it
			// to decide whether to offer the one-time "remember my stream" input.
			stream_url: row.stream_url,
			// Whether other players may be suggested this user as an opponent.
			// Read by the preferences toggle and by the profile's Suggested tab,
			// which tells a hidden viewer that the suggesting runs both ways.
			open_to_matches: row.open_to_matches === 1,
			// IANA zone id, null until the user saves one in Preferences. The
			// tournament scheduling DM prefers it over anything stored on the
			// slot, so it follows the player into a seat they are substituted
			// into; the account page reads it to decide whether its dropdown is
			// showing a saved zone or the browser-detected one.
			timezone: row.timezone,
			// When this account last accepted the rules text, null if it never
			// has. Display only: the upload and publish endpoints read the
			// column themselves (terms.ts) and are the gate, so a client that
			// ignores this still cannot upload or publish without agreeing.
			terms_accepted_at: row.terms_accepted_at,
		},
		200,
		cors,
	);
}

export async function handleSettings(
	request: Request,
	env: AuthEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);

	const session = await sessionFromRequest(env, request);
	if (!session) {
		return errorResponse("Unauthorized", 401, cors, "UNAUTHORIZED");
	}

	let parsed: unknown;
	try {
		parsed = await request.json();
	} catch {
		return errorResponse("Invalid JSON body", 400, cors, "INVALID_JSON");
	}
	const validation = v.safeParse(UserSettingsSchema, parsed);
	if (!validation.success) {
		return errorResponse(
			`Invalid body: ${validation.issues[0]?.message ?? "unknown"}`,
			400,
			cors,
			"INVALID_BODY",
		);
	}
	const { default_game_public, stream_url, open_to_matches, timezone } =
		validation.output;

	// Partial update: only the fields the caller sent are written (every schema
	// field is optional). stream_url: string sets, explicit null clears,
	// omitted leaves untouched.
	const sets: string[] = [];
	const binds: (string | number | null)[] = [];
	if (default_game_public !== undefined) {
		sets.push("default_game_public = ?");
		binds.push(default_game_public ? 1 : 0);
	}
	if (stream_url !== undefined) {
		sets.push("stream_url = ?");
		binds.push(stream_url);
	}
	if (open_to_matches !== undefined) {
		sets.push("open_to_matches = ?");
		binds.push(open_to_matches ? 1 : 0);
	}
	if (timezone !== undefined) {
		sets.push("timezone = ?");
		binds.push(timezone);
	}
	if (sets.length > 0) {
		await env.SHARE_DB.prepare(
			`UPDATE users SET ${sets.join(", ")} WHERE user_id = ?`,
		)
			.bind(...binds, session.data.user_id)
			.run();
	}

	// Echo the full current settings so the caller can refresh state without a
	// second round-trip, whichever subset it wrote.
	const row = await env.SHARE_DB.prepare(
		"SELECT default_game_public, stream_url, open_to_matches, timezone FROM users WHERE user_id = ?",
	)
		.bind(session.data.user_id)
		.first<{
			default_game_public: number;
			stream_url: string | null;
			open_to_matches: number;
			timezone: string | null;
		}>();
	return jsonResponse(
		{
			default_game_public: row?.default_game_public === 1,
			stream_url: row?.stream_url ?? null,
			open_to_matches: row?.open_to_matches === 1,
			timezone: row?.timezone ?? null,
		},
		200,
		cors,
	);
}

export async function handleLogout(
	request: Request,
	env: AuthEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);

	const session = await sessionFromRequest(env, request);
	if (session) {
		await deleteSession(env, session.token);
		// Audit trail only when a real session was torn down. Anonymous
		// hits to /v1/auth/logout still 204 (idempotent), but there's no
		// "logout" to record.
		try {
			await env.EVENTS_DB.prepare(
				`INSERT INTO events (event_type, user_id, ip_address)
				 VALUES ('logout', ?, ?)`,
			)
				.bind(session.data.user_id, getClientIp(request))
				.run();
		} catch (e) {
			logError("audit_event_log_failed", e, { event_type: "logout" });
		}
	}

	return new Response(null, {
		status: 204,
		headers: {
			"Set-Cookie": clearSessionCookie(env, request),
			...cors,
		},
	});
}
