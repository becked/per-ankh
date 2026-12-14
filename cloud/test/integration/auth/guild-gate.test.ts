// The Old World Discord sign-in gate on POST /v1/auth/discord/callback (issue
// #486), driven through the real OAuth start and callback with Discord's three
// endpoints stubbed: the token exchange, the user fetch and the guild member
// lookup.

import { applyD1Migrations, env, SELF } from "cloudflare:test";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { expectErrorCode, expectOk } from "../../helpers/assertions";
import { pollUntil } from "../../helpers/poll";
import { withVar } from "../../helpers/vars";

const REDIRECT_URI = "http://localhost:1420/auth/callback";
const GUILD_ID = "1581858526521729198";

beforeAll(async () => {
	await applyD1Migrations(env.SHARE_DB, env.TEST_MIGRATIONS);
	await applyD1Migrations(env.SECURITY_DB, env.TEST_SECURITY_MIGRATIONS);
});

afterEach(() => vi.unstubAllGlobals());

// Stubs Discord. `member` answers the guild member lookup; null means the
// test expects no lookup at all, and one fails the test.
function stubDiscord(
	discordId: string,
	member: (() => Response) | null,
): { memberCalls: () => number } {
	let calls = 0;
	vi.stubGlobal(
		"fetch",
		vi.fn((input: RequestInfo | URL) => {
			const url = String(input instanceof Request ? input.url : input);
			if (url.endsWith("/oauth2/token")) {
				return Promise.resolve(
					Response.json({
						access_token: "access",
						token_type: "Bearer",
						expires_in: 600,
						scope: "identify email",
					}),
				);
			}
			if (url.endsWith("/users/@me")) {
				return Promise.resolve(
					Response.json({
						id: discordId,
						username: `user${discordId.slice(-4)}`,
						global_name: null,
						avatar: null,
					}),
				);
			}
			if (url.includes(`/guilds/${GUILD_ID}/members/${discordId}`)) {
				calls++;
				if (!member) throw new Error("unexpected guild member lookup");
				return Promise.resolve(member());
			}
			throw new Error(`unstubbed fetch: ${url}`);
		}),
	);
	return { memberCalls: () => calls };
}

// Runs the start call for a pending cookie and state, then the callback.
async function signIn(): Promise<Response> {
	const start = await SELF.fetch("http://test/v1/auth/discord/start", {
		method: "POST",
		headers: {
			Origin: "http://localhost:1420",
			"Content-Type": "application/json",
		},
		body: JSON.stringify({ redirect_uri: REDIRECT_URI }),
	});
	const { authorize_url } = await expectOk<{ authorize_url: string }>(start);
	const state = new URL(authorize_url).searchParams.get("state")!;
	const pending = start.headers.get("Set-Cookie")!.split(";")[0];
	return SELF.fetch("http://test/v1/auth/discord/callback", {
		method: "POST",
		headers: {
			Origin: "http://localhost:1420",
			"Content-Type": "application/json",
			Cookie: pending,
		},
		body: JSON.stringify({ code: "code", state, redirect_uri: REDIRECT_URI }),
	});
}

async function userExists(discordId: string): Promise<boolean> {
	const row = await env.SHARE_DB.prepare(
		"SELECT 1 AS ok FROM users WHERE discord_id = ?",
	)
		.bind(discordId)
		.first();
	return row !== null;
}

async function withGate(body: () => Promise<void>): Promise<void> {
	await withVar("DISCORD_GUILD_ID", GUILD_ID, () =>
		withVar("DISCORD_BOT_TOKEN", "bot-token", body),
	);
}

describe("Old World Discord sign-in gate", () => {
	it("signs a member in", async () => {
		const discordId = "4860000000000000001";
		stubDiscord(discordId, () => Response.json({ user: { id: discordId } }));
		await withGate(async () => {
			const res = await signIn();
			await expectOk(res);
			expect(res.headers.get("Set-Cookie")).toContain("session=");
		});
		expect(await userExists(discordId)).toBe(true);
	});

	it("signs a pending member in", async () => {
		const discordId = "4860000000000000002";
		stubDiscord(discordId, () =>
			Response.json({ pending: true, user: { id: discordId } }),
		);
		await withGate(async () => {
			await expectOk(await signIn());
		});
		expect(await userExists(discordId)).toBe(true);
	});

	it("refuses a non-member with 403 and leaves no users row", async () => {
		const discordId = "4860000000000000003";
		stubDiscord(discordId, () =>
			Response.json(
				{ message: "Unknown Member", code: 10007 },
				{ status: 404 },
			),
		);
		await withGate(async () => {
			await expectErrorCode(await signIn(), {
				status: 403,
				code: "NOT_GUILD_MEMBER",
			});
		});
		expect(await userExists(discordId)).toBe(false);

		// Tagged guild_gate rather than teed as auth_fail.
		const row = async () =>
			env.SECURITY_DB.prepare(
				`SELECT reason FROM security_events
				 WHERE route = 'POST /v1/auth/discord/callback' AND status = 403`,
			).first<{ reason: string }>();
		await pollUntil(async () => (await row()) !== null);
		expect((await row())?.reason).toBe("guild_gate");
	});

	it("refuses with a retryable 502 when the bot is not in the server", async () => {
		const discordId = "4860000000000000004";
		stubDiscord(discordId, () =>
			Response.json({ message: "Unknown Guild", code: 10004 }, { status: 404 }),
		);
		await withGate(async () => {
			await expectErrorCode(await signIn(), {
				status: 502,
				code: "GUILD_CHECK_FAILED",
			});
		});
		expect(await userExists(discordId)).toBe(false);
	});

	it("refuses with a retryable 502 on a Discord error", async () => {
		const discordId = "4860000000000000005";
		stubDiscord(discordId, () => new Response("upstream", { status: 503 }));
		await withGate(async () => {
			await expectErrorCode(await signIn(), {
				status: 502,
				code: "GUILD_CHECK_FAILED",
			});
		});
		expect(await userExists(discordId)).toBe(false);
	});

	it("is off without the bot token, even with a guild id", async () => {
		const discordId = "4860000000000000006";
		const discord = stubDiscord(discordId, null);
		await withVar("DISCORD_GUILD_ID", GUILD_ID, () =>
			withVar("DISCORD_BOT_TOKEN", undefined, async () => {
				await expectOk(await signIn());
			}),
		);
		expect(discord.memberCalls()).toBe(0);
		expect(await userExists(discordId)).toBe(true);
	});
});
