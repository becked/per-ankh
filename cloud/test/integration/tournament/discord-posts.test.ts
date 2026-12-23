// The Discord bot's tournament posts (issue #548): the two cron jobs, fired
// through the Worker's own `scheduled` handler, and the admin's click. Discord
// is stubbed in every test.

import {
	applyD1Migrations,
	createExecutionContext,
	createScheduledController,
	env,
	waitOnExecutionContext,
} from "cloudflare:test";
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import worker from "../../../src/index";
import {
	DISCORD_DAILY_CRON,
	DISCORD_NEW_PARTS_CRON,
} from "../../../src/tournament/discord-posts";
import { TOURNAMENT_ADMIN_ACTIONS_PER_HOUR } from "../../../src/tournament/limits";
import { expectErrorCode, expectOk } from "../../helpers/assertions";
import { adminEventsForUser, metadataFor } from "../../helpers/audit-events";
import {
	makeTournament,
	makeUser,
	type TestTournament,
} from "../../helpers/builders";
import { request } from "../../helpers/requests";
import { withVar } from "../../helpers/vars";

const VIEWERS = { channel: "100", role: "101" };
const CASTERS = { channel: "200", role: "201" };

beforeAll(async () => {
	await applyD1Migrations(env.SHARE_DB, env.TEST_MIGRATIONS);
});

// The jobs cover every configured tournament, and a file's tests share one
// database, so each test starts with none.
beforeEach(async () => {
	await env.SHARE_DB.prepare("DELETE FROM tournament_discord_config").run();
});

afterEach(() => vi.unstubAllGlobals());

interface Sent {
	channel: string;
	content: string;
	allowed_mentions: { parse: string[]; roles: string[]; users: string[] };
}

// Stubs Discord. `answer` decides each response and defaults to accepting.
// Returns the messages Discord accepted; `take` empties the list.
function stubDiscord(
	answer: (channel: string) => Response = () => Response.json({ id: "1" }),
): { take: () => Sent[] } {
	let sent: Sent[] = [];
	vi.stubGlobal(
		"fetch",
		vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
			const channel = /\/api\/channels\/(\d+)\/messages$/.exec(
				String(input),
			)?.[1];
			if (!channel) throw new Error(`unstubbed fetch: ${String(input)}`);
			expect(new Headers(init?.headers).get("Authorization")).toBe("Bot token");
			const res = answer(channel);
			if (res.ok) {
				const body = JSON.parse(String(init?.body)) as Omit<Sent, "channel">;
				sent.push({ channel, ...body });
			}
			return Promise.resolve(res);
		}),
	);
	return {
		take: () => {
			const out = sent;
			sent = [];
			return out;
		},
	};
}

async function fire(cron: string, at: string): Promise<void> {
	await withVar("DISCORD_BOT_TOKEN", "token", async () => {
		const ctx = createExecutionContext();
		await worker.scheduled(
			createScheduledController({ scheduledTime: new Date(at), cron }),
			env as unknown as Parameters<typeof worker.scheduled>[1],
			ctx,
		);
		await waitOnExecutionContext(ctx);
	});
}
const daily = (at: string) => fire(DISCORD_DAILY_CRON, at);
const quarterHour = (at: string) => fire(DISCORD_NEW_PARTS_CRON, at);

async function configure(t: TestTournament): Promise<void> {
	await env.SHARE_DB.prepare(
		`INSERT INTO tournament_discord_config
		   (tournament_id, tournament_channel_id, stream_role_id,
		    casters_channel_id, casters_role_id)
		 VALUES (?, ?, ?, ?, ?)`,
	)
		.bind(
			t.tournamentId,
			VIEWERS.channel,
			VIEWERS.role,
			CASTERS.channel,
			CASTERS.role,
		)
		.run();
}

// A configured Swiss tournament with every match pending and unscheduled.
async function swiss(): Promise<TestTournament> {
	const t = await makeTournament({ advanceTo: "swiss-round-1-generated" });
	await configure(t);
	return t;
}

// Schedules one part, id "p1", on the tournament's nth pending match, through
// the real endpoint. Returns the text its lines carry.
async function schedule(
	t: TestTournament,
	n: number,
	at: string,
	caster?: string,
): Promise<string> {
	const m = (await t.matches()).filter((row) => row.status === "pending")[n];
	await expectOk(
		await request.patch({
			path: `/v1/tournaments/${t.tournamentId}/matches/${m.match_id}/schedule`,
			as: t.admin,
			body: {
				parts: [
					{
						id: "p1",
						scheduled_at: at,
						casters: caster ? [{ user_id: null, name: caster }] : [],
						streams: [],
					},
				],
			},
		}),
	);
	return `Match ${String(m.match_number).padStart(3, "0")} `;
}

const inChannel = (sent: Sent[], target: { channel: string }) =>
	sent.filter((m) => m.channel === target.channel);

const DAILY = "2026-08-01T05:07:00.000Z";
const NOON = "2026-08-01T12:00:00.000Z";
const QUARTER_PAST = "2026-08-01T12:15:00.000Z";
const HALF_PAST = "2026-08-01T12:30:00.000Z";
const TONIGHT = "2026-08-01T20:00:00.000Z";
const LATER_TONIGHT = "2026-08-01T22:00:00.000Z";
const NEXT_WEEK = "2026-08-08T20:00:00.000Z";

describe("daily posts", () => {
	it("posts to both channels once when the cron runs twice on a date", async () => {
		const t = await swiss();
		const line = await schedule(t, 0, NEXT_WEEK);
		const discord = stubDiscord();
		await daily(DAILY);
		const sent = discord.take();
		expect(sent.map((m) => m.channel)).toEqual(["100", "200"]);
		expect(sent[0].content).toMatch(/^<@&101>\nUpcoming matches\n\n/);
		expect(sent[0].content).toContain(line);
		expect(sent[0].content).toContain("[needs a caster]");
		expect(sent[0].content).toContain("To be scheduled");
		expect(sent[1].content).toMatch(/^<@&201>\nMatches needing casters\n\n/);
		expect(sent[1].allowed_mentions).toEqual({
			parse: [],
			roles: ["201"],
			users: [],
		});

		await daily(DAILY);
		expect(discord.take()).toEqual([]);
		await daily("2026-08-02T05:07:00.000Z");
		expect(discord.take()).toHaveLength(2);
	});

	it("mentions claimed players by id and names the rest", async () => {
		const owner = await makeUser();
		const t = await makeTournament({
			slotsPerDivision: 2,
			slotOwners: { A: [owner] },
			advanceTo: "swiss-round-1-generated",
		});
		await configure(t);
		await schedule(t, 0, TONIGHT);
		await schedule(t, 1, TONIGHT);
		const discord = stubDiscord();
		await daily(DAILY);
		const [post] = inChannel(discord.take(), VIEWERS);
		expect(post.content).toContain(`<@${owner.discordId}>`);
		expect(post.content).toContain(t.slotsByDivision.A[1].discordUsername);
		expect(post.allowed_mentions.users).toEqual([owner.discordId]);
	});

	it("posts nothing when no part is upcoming", async () => {
		await swiss(); // every match still to be scheduled
		const discord = stubDiscord();
		await daily(DAILY);
		expect(discord.take()).toEqual([]);
	});

	it("skips a tournament with no configuration, or in setup or complete", async () => {
		const unconfigured = await makeTournament({
			advanceTo: "swiss-round-1-generated",
		});
		await schedule(unconfigured, 0, TONIGHT);
		const t = await swiss();
		await schedule(t, 0, TONIGHT);
		const discord = stubDiscord();
		for (const status of ["setup", "complete"]) {
			await env.SHARE_DB.prepare(
				"UPDATE tournaments SET status = ? WHERE tournament_id = ?",
			)
				.bind(status, t.tournamentId)
				.run();
			await daily(DAILY);
			await quarterHour(NOON);
		}
		expect(discord.take()).toEqual([]);
	});

	it("does nothing without a bot token", async () => {
		const t = await swiss();
		await schedule(t, 0, TONIGHT);
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);
		await withVar("DISCORD_BOT_TOKEN", undefined, async () => {
			for (const cron of [DISCORD_DAILY_CRON, DISCORD_NEW_PARTS_CRON]) {
				await worker.scheduled(
					createScheduledController({ scheduledTime: new Date(NOON), cron }),
					env as unknown as Parameters<typeof worker.scheduled>[1],
					createExecutionContext(),
				);
			}
		});
		expect(fetchMock).not.toHaveBeenCalled();
	});
});

describe("newly scheduled matches needing casters", () => {
	it("announces a part once, and again after a reschedule", async () => {
		const t = await swiss();
		const line = await schedule(t, 0, NEXT_WEEK);
		const discord = stubDiscord();
		await quarterHour(NOON);
		const sent = discord.take();
		// Next week is past the next daily post, so the viewers are not told.
		expect(sent.map((m) => m.channel)).toEqual([CASTERS.channel]);
		expect(sent[0].content).toMatch(
			/^<@&201>\nNewly scheduled matches needing casters\n\n/,
		);
		expect(sent[0].content).toContain(line);

		await quarterHour(QUARTER_PAST);
		expect(discord.take()).toEqual([]);

		await schedule(t, 0, "2026-08-09T20:00:00.000Z");
		await quarterHour(HALF_PAST);
		expect(discord.take()).toHaveLength(1);
	});

	it("skips a part with a caster, and a part already started", async () => {
		const t = await swiss();
		await schedule(t, 0, NEXT_WEEK, "Zed");
		await schedule(t, 1, "2026-08-01T11:30:00.000Z");
		const discord = stubDiscord();
		await quarterHour(NOON);
		expect(discord.take()).toEqual([]);
	});
});

describe("newly scheduled matches", () => {
	it("announces what the daily post is too late for, and not what it listed", async () => {
		const t = await swiss();
		const listed = await schedule(t, 0, TONIGHT, "Zed");
		const discord = stubDiscord();
		await daily(DAILY);
		expect(inChannel(discord.take(), VIEWERS)[0].content).toContain(listed);

		const added = await schedule(t, 1, TONIGHT, "Zed");
		await quarterHour(NOON);
		const [post, ...rest] = discord.take();
		expect(rest).toEqual([]);
		expect(post.channel).toBe(VIEWERS.channel);
		expect(post.content).toMatch(/^<@&101>\nNewly scheduled matches\n\n/);
		expect(post.content).toContain(added);
		expect(post.content).toContain("[cast by Zed]");
		expect(post.content).not.toContain(listed);

		await quarterHour(QUARTER_PAST);
		expect(discord.take()).toEqual([]);

		await schedule(t, 0, LATER_TONIGHT, "Zed");
		await quarterHour(HALF_PAST);
		expect(discord.take()[0].content).toContain(listed);
	});
});

describe("a failed send", () => {
	const refuse = () =>
		Response.json({ message: "Missing Access", code: 50001 }, { status: 403 });

	it("leaves no announcement, so the next run posts again", async () => {
		const t = await swiss();
		await schedule(t, 0, TONIGHT);
		const failing = stubDiscord(refuse);
		await quarterHour(NOON);
		expect(failing.take()).toEqual([]);

		vi.stubGlobal("fetch", () => Promise.reject(new Error("network")));
		await quarterHour(QUARTER_PAST);

		const discord = stubDiscord();
		await quarterHour(HALF_PAST);
		expect(discord.take().map((m) => m.channel)).toEqual(["200", "100"]);
	});

	it("does not stop the other channel's post, and loses the day's own", async () => {
		const t = await swiss();
		await schedule(t, 0, NEXT_WEEK);
		const discord = stubDiscord((channel) =>
			channel === VIEWERS.channel ? refuse() : Response.json({}),
		);
		await daily(DAILY);
		expect(discord.take().map((m) => m.channel)).toEqual([CASTERS.channel]);
		await daily(DAILY);
		expect(discord.take()).toEqual([]);
	});
});

describe("POST /v1/tournaments/:slug/discord-posts", () => {
	const FAR = "2099-08-01T20:00:00.000Z";
	const click = (
		t: TestTournament,
		kind: string,
		as: { sessionToken: string } = t.admin,
		ref = t.slug,
	) =>
		request.post({
			path: `/v1/tournaments/${ref}/discord-posts`,
			as,
			body: { kind },
		});

	it("sends each post to its channel, by id or slug, and spends the admin budget", async () => {
		const t = await swiss();
		await schedule(t, 0, FAR);
		const discord = stubDiscord();
		await withVar("DISCORD_BOT_TOKEN", "token", async () => {
			expect(await expectOk(await click(t, "upcoming"))).toEqual({ sent: 1 });
			expect(
				await expectOk(
					await click(t, "needs_casters", t.admin, t.tournamentId),
				),
			).toEqual({ sent: 1 });
		});
		expect(discord.take().map((m) => m.channel)).toEqual(["100", "200"]);
		expect(
			metadataFor(
				await adminEventsForUser(t.admin.userId),
				"discord_post_sent",
			),
		).toMatchObject({ kind: "upcoming", messages: 1 });

		// Neither the day's claim nor an announcement was written.
		const rows = await env.SHARE_DB.prepare(
			`SELECT last_daily_on,
			   (SELECT COUNT(*) FROM tournament_match_announcements a
			    JOIN tournament_matches m ON m.match_id = a.match_id
			    JOIN tournament_rounds r ON r.round_id = m.round_id
			    WHERE r.tournament_id = c.tournament_id) AS announced
			 FROM tournament_discord_config c WHERE tournament_id = ?`,
		)
			.bind(t.tournamentId)
			.first();
		expect(rows).toEqual({ last_daily_on: null, announced: 0 });
	});

	it("sends nothing when there is nothing to post", async () => {
		const t = await swiss();
		const discord = stubDiscord();
		await withVar("DISCORD_BOT_TOKEN", "token", async () => {
			expect(await expectOk(await click(t, "upcoming"))).toEqual({ sent: 0 });
		});
		expect(discord.take()).toEqual([]);
		expect(
			metadataFor(
				await adminEventsForUser(t.admin.userId),
				"discord_post_sent",
			),
		).toBeUndefined();
	});

	it("refuses a non-admin, a missing configuration and a spent budget", async () => {
		const t = await swiss();
		const unconfigured = await makeTournament();
		const outsider = await makeUser();
		stubDiscord();
		await withVar("DISCORD_BOT_TOKEN", "token", async () => {
			await expectErrorCode(await click(t, "upcoming", outsider), {
				status: 403,
				code: "NOT_TOURNAMENT_ADMIN",
			});
			await expectErrorCode(
				await click(t, "upcoming", outsider, "no-such-slug"),
				{ status: 403, code: "NOT_TOURNAMENT_ADMIN" },
			);
			await expectErrorCode(await click(unconfigured, "upcoming"), {
				status: 409,
				code: "DISCORD_NOT_CONFIGURED",
			});
			await env.SHARE_DB.batch(
				Array.from({ length: TOURNAMENT_ADMIN_ACTIONS_PER_HOUR }, () =>
					env.SHARE_DB.prepare(
						"INSERT INTO events (event_type, user_id) VALUES ('tournament_admin', ?)",
					).bind(t.admin.userId),
				),
			);
			await expectErrorCode(await click(t, "upcoming"), {
				status: 429,
				code: "RATE_LIMIT_TOURNAMENT_ADMIN",
			});
		});
	});

	it("reports a refused send and a missing token", async () => {
		const t = await swiss();
		await schedule(t, 0, FAR);
		stubDiscord(() => Response.json({ code: 50001 }, { status: 403 }));
		await withVar("DISCORD_BOT_TOKEN", "token", async () => {
			await expectErrorCode(await click(t, "upcoming"), {
				status: 502,
				code: "DISCORD_SEND_FAILED",
			});
		});
		await expectErrorCode(await click(t, "upcoming"), {
			status: 503,
			code: "DISCORD_UNAVAILABLE",
		});
	});
});

describe("has_discord_config", () => {
	it("is told to an admin and hidden from everyone else", async () => {
		const t = await swiss();
		const read = async (as?: { sessionToken: string }) => {
			const page = await expectOk<{
				tournament: { has_discord_config: boolean };
			}>(await request.get({ path: `/v1/tournaments/${t.slug}/page`, as }));
			const detail = await expectOk<{ has_discord_config: boolean }>(
				await request.get({ path: `/v1/tournaments/${t.slug}`, as }),
			);
			return [page.tournament.has_discord_config, detail.has_discord_config];
		};
		expect(await read(t.admin)).toEqual([true, true]);
		expect(await read()).toEqual([false, false]);
		const other = await makeTournament();
		expect(
			await expectOk(
				await request.get({
					path: `/v1/tournaments/${other.slug}`,
					as: other.admin,
				}),
			),
		).toMatchObject({ has_discord_config: false });
	});
});
