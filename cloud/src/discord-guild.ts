// Old World Discord membership check (issue #486).
//
// Sign-in is limited to members of one Discord server. The user's OAuth scope
// stays `identify email`, so the consent screen does not change: the Worker
// asks with the application's bot token instead. The bot is added to the
// server once and never connects to the Gateway. The member lookup needs no
// permission and works with every privileged intent off. The tournament posts
// (tournament/discord-posts.ts) need View Channel and Send Messages in the
// channels they go to.
//
// Measured against Discord on 2026-12-13 (issue #486):
//   200            the user is a member (a `pending: true` member included)
//   404 / 10007    Unknown Member: a real user who is not in the server
//   404 / 10013    Unknown User: the id does not exist
//   404 / 10004    Unknown Guild: the bot is not in the server
// A non-member and a missing bot are both 404, so the branch is on the JSON
// `code`, never on the status alone. Everything except 10007 is a failure of
// the check, not an answer about the user.
//
// The lookup is shared, so the sign-in gate and an operator's count of
// existing users read Discord's answer the same way. `git grep -n
// 'lookupGuildMembership('` finds the callers.

export interface GuildGateEnv {
	// The server whose members may sign in, and whose slash commands are
	// answered (discord/interactions.ts). A [vars] value per environment.
	DISCORD_GUILD_ID?: string;
	// The application's bot token. A per-environment secret.
	DISCORD_BOT_TOKEN?: string;
}

export interface GuildGateConfig {
	guildId: string;
	botToken: string;
}

export type GuildMembership =
	| { kind: "member" }
	| { kind: "not_member" }
	// The check did not answer.
	| ({ kind: "failed" } & DiscordError);

// Why a Discord request failed. `status` is 0 when the request never landed;
// `code` is Discord's JSON error code when the body carried one.
// `retryAfterSeconds` is set on a 429.
export interface DiscordError {
	status: number;
	code: number | null;
	retryAfterSeconds: number | null;
}

// The same unversioned base the OAuth URLs in auth.ts use.
export const DISCORD_API = "https://discord.com/api";
const UNKNOWN_MEMBER = 10007;

// The gate is on only when both values are set. Local dev and the test suite
// both have the guild id from the top-level vars and no token, so sign-in
// there is ungated.
export function guildGateConfig(env: GuildGateEnv): GuildGateConfig | null {
	const guildId = env.DISCORD_GUILD_ID;
	const botToken = env.DISCORD_BOT_TOKEN;
	if (!guildId || !botToken) return null;
	return { guildId, botToken };
}

export async function lookupGuildMembership(
	config: GuildGateConfig,
	discordUserId: string,
): Promise<GuildMembership> {
	let res: Response;
	try {
		res = await fetch(
			`${DISCORD_API}/guilds/${config.guildId}/members/${discordUserId}`,
			{ headers: { Authorization: `Bot ${config.botToken}` } },
		);
	} catch {
		return { kind: "failed", status: 0, code: null, retryAfterSeconds: null };
	}
	if (res.ok) {
		// The member object is not read: membership is the whole answer.
		await res.body?.cancel();
		return { kind: "member" };
	}
	const error = await readDiscordError(res);
	if (error.status === 404 && error.code === UNKNOWN_MEMBER) {
		return { kind: "not_member" };
	}
	return { kind: "failed", ...error };
}

// Reads the body of a response that is not ok.
export async function readDiscordError(res: Response): Promise<DiscordError> {
	const body = (await res.json().catch(() => null)) as {
		code?: unknown;
		retry_after?: unknown;
	} | null;
	const retryAfter =
		typeof body?.retry_after === "number" ? body.retry_after : null;
	return {
		status: res.status,
		code: typeof body?.code === "number" ? body.code : null,
		retryAfterSeconds: res.status === 429 ? retryAfter : null,
	};
}
