// The membership lookup's branch on Discord's answer (issue #486). A
// non-member and a missing bot are both 404, so the JSON code decides.

import { afterEach, describe, expect, it, vi } from "vitest";
import { guildGateConfig, lookupGuildMembership } from "./discord-guild";

const CONFIG = { guildId: "1581858526521729198", botToken: "bot-token" };

function stubDiscord(response: () => Response): ReturnType<typeof vi.fn> {
	const fetchMock = vi.fn(() => Promise.resolve(response()));
	vi.stubGlobal("fetch", fetchMock);
	return fetchMock;
}

function discordError(status: number, body: object): Response {
	return new Response(JSON.stringify(body), { status });
}

afterEach(() => vi.unstubAllGlobals());

describe("guildGateConfig", () => {
	it("is on only when both the guild id and the bot token are set", () => {
		expect(
			guildGateConfig({ DISCORD_GUILD_ID: "1", DISCORD_BOT_TOKEN: "t" }),
		).toEqual({ guildId: "1", botToken: "t" });
		expect(guildGateConfig({ DISCORD_GUILD_ID: "1" })).toBeNull();
		expect(guildGateConfig({ DISCORD_BOT_TOKEN: "t" })).toBeNull();
		expect(
			guildGateConfig({ DISCORD_GUILD_ID: "", DISCORD_BOT_TOKEN: "t" }),
		).toBeNull();
	});
});

describe("lookupGuildMembership", () => {
	it("asks the member route with the bot token", async () => {
		const fetchMock = stubDiscord(
			() => new Response(JSON.stringify({ user: {} })),
		);
		await lookupGuildMembership(CONFIG, "42");
		expect(fetchMock).toHaveBeenCalledWith(
			"https://discord.com/api/guilds/1581858526521729198/members/42",
			{ headers: { Authorization: "Bot bot-token" } },
		);
	});

	it("reads a 200 as a member, a pending one included", async () => {
		stubDiscord(
			() => new Response(JSON.stringify({ pending: true, user: {} })),
		);
		expect(await lookupGuildMembership(CONFIG, "42")).toEqual({
			kind: "member",
		});
	});

	it("reads 404 Unknown Member as not a member", async () => {
		stubDiscord(() =>
			discordError(404, { message: "Unknown Member", code: 10007 }),
		);
		expect(await lookupGuildMembership(CONFIG, "42")).toEqual({
			kind: "not_member",
		});
	});

	it("reads 404 Unknown Guild as a failed check, not a non-member", async () => {
		stubDiscord(() =>
			discordError(404, { message: "Unknown Guild", code: 10004 }),
		);
		expect(await lookupGuildMembership(CONFIG, "42")).toEqual({
			kind: "failed",
			status: 404,
			code: 10004,
			retryAfterSeconds: null,
		});
	});

	it("reads 404 Unknown User as a failed check", async () => {
		stubDiscord(() =>
			discordError(404, { message: "Unknown User", code: 10013 }),
		);
		expect(await lookupGuildMembership(CONFIG, "42")).toMatchObject({
			kind: "failed",
			code: 10013,
		});
	});

	it("carries retry_after on a 429", async () => {
		stubDiscord(() =>
			discordError(429, { message: "rate limited", retry_after: 0.4 }),
		);
		expect(await lookupGuildMembership(CONFIG, "42")).toEqual({
			kind: "failed",
			status: 429,
			code: null,
			retryAfterSeconds: 0.4,
		});
	});

	it("reads a non-JSON 5xx and a network error as failed checks", async () => {
		stubDiscord(() => new Response("bad gateway", { status: 502 }));
		expect(await lookupGuildMembership(CONFIG, "42")).toMatchObject({
			kind: "failed",
			status: 502,
			code: null,
		});
		vi.stubGlobal(
			"fetch",
			vi.fn(() => Promise.reject(new Error("offline"))),
		);
		expect(await lookupGuildMembership(CONFIG, "42")).toMatchObject({
			kind: "failed",
			status: 0,
		});
	});
});
