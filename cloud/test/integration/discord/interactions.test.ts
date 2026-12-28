// POST /v1/discord/interactions (issue #520), against real D1 and KV. Requests
// are signed with a key pair generated here, and the model and Discord's
// webhook are stubbed. The chart is rendered for real: the wasm rasterizer
// resolves in this pool.

import { applyD1Migrations, env, SELF } from "cloudflare:test";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import {
	ASK_QUESTION_OPTION,
	ASK_SUBCOMMAND_NAME,
	COMMAND_NAME,
} from "../../../src/discord/commands";
import { loggedLines } from "../../../src/logged-lines";
import { ASK_DISABLED_KEY } from "../../../src/query/ask";
import { QUESTIONS_BY_SOURCE_SQL } from "../../../src/query/ask-usage";
import { bytesToHex } from "../../../src/util";
import { seedAiUsage } from "../../helpers/ai-usage";
import { resetAskState, toolReply } from "../../helpers/ask";
import { expectErrorCode } from "../../helpers/assertions";
import { makeUser, type TestUser } from "../../helpers/builders";
import { pollUntil } from "../../helpers/poll";
import { postMultipart, request } from "../../helpers/requests";
import { buildUploadFormData } from "../../helpers/save-blob";
import { setVars, withVar } from "../../helpers/vars";

const GUILD_ID = "5200000000000000001";
const APPLICATION_ID = "5200000000000000002";
// Not the value in wrangler.toml, so a reply that links to a literal fails.
const SITE = "https://site.test";
const EPHEMERAL = 64;

let restoreVars: () => void;
let privateKey: CryptoKey;
let alice: TestUser;

beforeAll(async () => {
	await applyD1Migrations(env.SHARE_DB, env.TEST_MIGRATIONS);
	await applyD1Migrations(env.SECURITY_DB, env.TEST_SECURITY_MIGRATIONS);

	const pair = (await crypto.subtle.generateKey("Ed25519", true, [
		"sign",
		"verify",
	])) as CryptoKeyPair;
	privateKey = pair.privateKey;
	restoreVars = setVars({
		DISCORD_PUBLIC_KEY: bytesToHex(
			(await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer,
		),
		DISCORD_GUILD_ID: GUILD_ID,
		DISCORD_CLIENT_ID: APPLICATION_ID,
		FRONTEND_ORIGIN: SITE,
	});

	// Alice claims seat 0 of a public game: Egypt, beside Rome on seat 1
	// (test/helpers/save-blob.ts). So a question grouped by nation has two
	// rows, and one with no grouping has one.
	alice = await makeUser({ displayName: "Alice" });
	const res = await postMultipart({
		path: "/v1/games",
		form: await buildUploadFormData({ uploaderIndex: 0, winnerIndex: 0 }),
		as: alice,
	});
	expect(res.status).toBe(201);
});

afterAll(() => restoreVars());

// ---------- The model ----------

let modelCalls = 0;
let replies: (() => unknown)[] = [];

const SEATS_BY_NATION = {
	kind: "selection",
	source: "player_summaries",
	measure: "seats",
	dimensions: ["nation"],
};
const SEATS = {
	kind: "selection",
	source: "player_summaries",
	measure: "seats",
};

// ---------- Discord's webhook ----------

// A block inside the answer's container. Which fields it has depends on its
// type.
interface Block {
	type: number;
	content?: string;
	items?: { media: { url: string } }[];
	components?: { label?: string; url?: string; content?: string }[];
	accessory?: { label: string; custom_id: string };
}

interface Edit {
	token: string;
	message: {
		content?: string;
		flags?: number;
		components?: { type: number; components: Block[] }[];
		attachments?: { id: number; filename: string }[];
		allowed_mentions?: unknown;
	};
	// The attached chart, when the edit was multipart.
	file: { name: string; bytes: Uint8Array } | null;
}

let edits: Edit[] = [];

const blocks = (edit: Edit): Block[] => edit.message.components![0].components;

const texts = (edit: Edit): string[] =>
	blocks(edit).flatMap((b) => b.content ?? []);

const imageUrls = (edit: Edit): string[] =>
	blocks(edit).flatMap((b) => b.items?.map((i) => i.media.url) ?? []);

// The status Discord answers each edit with, in order. 200 once it runs out.
let editStatuses: number[] = [];

beforeEach(async () => {
	modelCalls = 0;
	replies = [];
	edits = [];
	editStatuses = [];
	(env as unknown as { AI: unknown }).AI = {
		run: async () => {
			modelCalls++;
			const next = replies.shift();
			if (!next) throw new Error("no stubbed reply left");
			return next();
		},
	};
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input instanceof Request ? input.url : input);
			const match = new RegExp(
				`/webhooks/${APPLICATION_ID}/([^/]+)/messages/@original$`,
			).exec(url);
			if (!match || init?.method !== "PATCH") {
				throw new Error(`unstubbed fetch: ${init?.method} ${url}`);
			}
			const body = init.body;
			if (body instanceof FormData) {
				const file = body.get("files[0]") as File;
				edits.push({
					token: match[1],
					message: JSON.parse(body.get("payload_json") as string),
					file: {
						name: file.name,
						bytes: new Uint8Array(await file.arrayBuffer()),
					},
				});
			} else {
				edits.push({
					token: match[1],
					message: JSON.parse(body as string),
					file: null,
				});
			}
			return Response.json({}, { status: editStatuses.shift() ?? 200 });
		}),
	);
	await resetAskState();
	await env.SHARE_DB.prepare(
		`DELETE FROM events WHERE event_type = 'discord_ask'`,
	).run();
});

afterEach(() => vi.unstubAllGlobals());

// The first render compiles the rasterizer, so this waits longer than
// pollUntil's half second.
async function waitForEdits(count = 1): Promise<void> {
	for (let i = 0; i < 20 && edits.length < count; i++) {
		await pollUntil(() => edits.length >= count);
	}
	expect(edits).toHaveLength(count);
}

// ---------- Requests ----------

async function post(
	body: string,
	headers: Record<string, string>,
): Promise<Response> {
	return SELF.fetch("http://test/v1/discord/interactions", {
		method: "POST",
		headers: { "Content-Type": "application/json", ...headers },
		body,
	});
}

async function signed(interaction: unknown): Promise<Response> {
	const body = JSON.stringify(interaction);
	const timestamp = String(Math.floor(Date.now() / 1000));
	const signature = bytesToHex(
		await crypto.subtle.sign(
			"Ed25519",
			privateKey,
			new TextEncoder().encode(timestamp + body),
		),
	);
	return post(body, {
		"X-Signature-Ed25519": signature,
		"X-Signature-Timestamp": timestamp,
	});
}

let tokens = 0;

function askCommand(
	question: string,
	discordId: string,
	guildId: string = GUILD_ID,
	subcommand: string = ASK_SUBCOMMAND_NAME,
): Record<string, unknown> {
	return {
		type: 2,
		token: `token-${++tokens}`,
		guild_id: guildId,
		member: { user: { id: discordId } },
		data: {
			name: COMMAND_NAME,
			options: [
				{
					name: subcommand,
					options: [{ name: ASK_QUESTION_OPTION, value: question }],
				},
			],
		},
	};
}

interface InteractionResponse {
	type: number;
	data?: { content: string; flags?: number; allowed_mentions: unknown };
}

async function ask(
	question: string,
	as: TestUser = alice,
): Promise<InteractionResponse> {
	const res = await signed(askCommand(question, as.discordId));
	expect(res.status).toBe(200);
	return res.json<InteractionResponse>();
}

// A reply only the asker sees, sent in place of the deferred message.
function expectEphemeral(response: InteractionResponse): string {
	expect(response.type).toBe(4);
	expect(response.data?.flags).toBe(EPHEMERAL);
	expect(response.data?.allowed_mentions).toEqual({ parse: [] });
	return response.data!.content;
}

// The deferred message: public, so it carries no flags.
function expectDeferred(response: InteractionResponse): void {
	expect(response).toEqual({ type: 5 });
}

// The public edit of the deferred message that carries a refusal.
async function expectPublicRefusal(): Promise<string> {
	await waitForEdits();
	const { message, file } = edits[0];
	expect(file).toBeNull();
	expect(message.flags).toBeUndefined();
	expect(message.components).toBeUndefined();
	expect(message.allowed_mentions).toEqual({ parse: [] });
	return message.content!;
}

interface LedgerRow {
	user_id: string;
	source: string | null;
	ip_address: string | null;
}

async function ledger(): Promise<LedgerRow[]> {
	const rows = await env.SHARE_DB.prepare(
		`SELECT user_id, source, ip_address FROM ai_usage
		 WHERE feature = 'ask' ORDER BY id`,
	).all<LedgerRow>();
	return rows.results;
}

async function askEvents(userId: string): Promise<number> {
	const row = await env.SHARE_DB.prepare(
		`SELECT COUNT(*) AS n FROM events
		 WHERE event_type = 'discord_ask' AND user_id = ?`,
	)
		.bind(userId)
		.first<{ n: number }>();
	return row?.n ?? 0;
}

// ---------- Tests ----------

describe("the signature", () => {
	it("answers a signed PING with a PONG and no CORS headers", async () => {
		const res = await signed({ type: 1 });
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ type: 1 });
		expect(res.headers.get("Access-Control-Allow-Origin")).toBeNull();
	});

	it("refuses an invalid signature", async () => {
		const res = await post(JSON.stringify({ type: 1 }), {
			"X-Signature-Ed25519": "00".repeat(64),
			"X-Signature-Timestamp": "1700000000",
		});
		await expectErrorCode(res, { status: 401, code: "INVALID_SIGNATURE" });
	});

	it("refuses a request with no signature headers", async () => {
		const res = await post(JSON.stringify({ type: 1 }), {});
		await expectErrorCode(res, { status: 401, code: "INVALID_SIGNATURE" });
	});

	it("refuses a body over the size cap, before the signature check", async () => {
		const res = await post("x".repeat(100_000), {});
		await expectErrorCode(res, { status: 413, code: "BODY_TOO_LARGE" });
	});

	it("is off when the public key is not set", async () => {
		await withVar("DISCORD_PUBLIC_KEY", undefined, async () => {
			const res = await signed({ type: 1 });
			await expectErrorCode(res, { status: 404, code: "NOT_FOUND" });
		});
	});
});

describe("who may ask", () => {
	it("refuses an interaction from another server", async () => {
		const res = await signed(
			askCommand("How many seats?", alice.discordId, "5200000000000000099"),
		);
		expectEphemeral(await res.json<InteractionResponse>());
		expect(modelCalls).toBe(0);
		expect(await askEvents(alice.userId)).toBe(0);
	});

	it("refuses an unknown subcommand", async () => {
		const res = await signed(
			askCommand("How many seats?", alice.discordId, GUILD_ID, "other"),
		);
		const content = expectEphemeral(await res.json<InteractionResponse>());
		expect(content).toBe("Unknown command.");
		expect(modelCalls).toBe(0);
		expect(await askEvents(alice.userId)).toBe(0);
	});

	it("tells a Discord user with no account to sign in", async () => {
		const res = await signed(
			askCommand("How many seats?", "5200000000000000777"),
		);
		const content = expectEphemeral(await res.json<InteractionResponse>());
		expect(content).toContain(`Sign in at ${SITE} first`);
		expect(modelCalls).toBe(0);
		expect(await ledger()).toEqual([]);
	});

	it("refuses an empty question", async () => {
		expectEphemeral(await ask("   "));
		expect(modelCalls).toBe(0);
	});
});

describe("an answered question", () => {
	it("defers, then edits the message with the answer and the attached chart", async () => {
		replies = [() => toolReply(SEATS_BY_NATION)];
		expectDeferred(await ask("Which nations <@1> are played?"));
		await waitForEdits();

		const { token, message, file } = edits[0];
		expect(token).toBe(`token-${tokens}`);
		expect(message.content).toBeUndefined();
		expect(message.flags).toBe(1 << 15);
		expect(message.allowed_mentions).toEqual({ parse: [] });
		expect(message.attachments).toEqual([{ id: 0, filename: "chart.png" }]);
		expect(imageUrls(edits[0])).toEqual(["attachment://chart.png"]);
		expect(texts(edits[0])).toEqual([
			"**Which nations \\<@1> are played?**",
			"> -# *Matches played by nation*",
		]);
		expect(blocks(edits[0]).at(-1)?.components).toMatchObject([
			{
				label: "Open in Explore",
				url: `${SITE}/stats/explore?source=player_summaries&dim=nation&measure=seats`,
			},
		]);
		expect(file?.name).toBe("chart.png");
		expect([...file!.bytes.slice(0, 8)]).toEqual([
			0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
		]);

		expect(modelCalls).toBe(1);
		// Charged to the asker's account, with no IP: every interaction arrives
		// from Discord's servers.
		expect(await ledger()).toEqual([
			{ user_id: alice.userId, source: "discord", ip_address: null },
		]);
	});

	it("answers a repeated question from the cache, with no model call", async () => {
		replies = [() => toolReply(SEATS_BY_NATION)];
		expectDeferred(await ask("Which nations are played?"));
		await waitForEdits(1);
		expectDeferred(await ask("which nations  are played?"));
		await waitForEdits(2);

		expect(modelCalls).toBe(1);
		expect(await ledger()).toHaveLength(1);
		expect(imageUrls(edits[1])).toEqual(["attachment://chart.png"]);
	});

	it("sends an answer with one row as an image", async () => {
		replies = [() => toolReply(SEATS)];
		expectDeferred(await ask("How many seats are there?"));
		await waitForEdits();

		expect(edits[0].file?.name).toBe("chart.png");
		expect(imageUrls(edits[0])).toEqual(["attachment://chart.png"]);
		expect(texts(edits[0])).toEqual([
			"**How many seats are there?**",
			"> -# *Matches played*",
		]);
	});

	it("names a player filter's value in the selection in words", async () => {
		replies = [
			() =>
				toolReply({
					...SEATS,
					filters: [{ key: "player", op: "in", values: ["alice"] }],
				}),
		];
		expectDeferred(await ask("How many games has Alice played?"));
		await waitForEdits();
		expect(texts(edits[0])).toContain(
			"> -# *Matches played, where player is Alice*",
		);
	});
});

describe("the limits a question shares with the site", () => {
	it("counts a site question and a bot question against one per-account limit", async () => {
		await withVar("PER_USER_QUERY_ASKS_PER_DAY", "1", async () => {
			replies = [() => toolReply(SEATS)];
			const site = await request.post({
				path: "/v1/query/ask",
				body: { question: "How many seats are there?" },
				as: alice,
			});
			expect(site.status).toBe(200);

			const content = expectEphemeral(await ask("Which nations are played?"));
			expect(content).toContain("in the last 24 hours");
			expect(modelCalls).toBe(1);
			expect(edits).toHaveLength(0);
		});
	});

	it("counts a bot question against the site's limit too", async () => {
		await withVar("PER_USER_QUERY_ASKS_PER_DAY", "1", async () => {
			replies = [() => toolReply(SEATS)];
			expectDeferred(await ask("How many seats are there?"));
			await waitForEdits();

			const site = await request.post({
				path: "/v1/query/ask",
				body: { question: "Which nations are played?" },
				as: alice,
			});
			await expectErrorCode(site, {
				status: 429,
				code: "RATE_LIMIT_ASK_USER",
			});
		});
	});

	it("records where each question was asked", async () => {
		replies = [() => toolReply(SEATS), () => toolReply(SEATS_BY_NATION)];
		const site = await request.post({
			path: "/v1/query/ask",
			body: { question: "How many seats are there?" },
			as: alice,
		});
		expect(site.status).toBe(200);
		expectDeferred(await ask("Which nations are played?"));
		await waitForEdits();

		expect((await ledger()).map((row) => row.source)).toEqual([
			"site",
			"discord",
		]);
		// The statement `./per-ankh admin ask status` counts them with.
		const counted = await env.SHARE_DB.prepare(
			QUESTIONS_BY_SOURCE_SQL.day,
		).all();
		expect(counted.results).toEqual([
			{ source: "discord", questions: 1 },
			{ source: "site", questions: 1 },
		]);
	});
});

describe("a refusal before the deferred message", () => {
	it("refuses while the off switch is set", async () => {
		await env.SESSIONS_KV.put(ASK_DISABLED_KEY, "1");
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		try {
			const content = expectEphemeral(await ask("How many seats are there?"));
			expect(content).toContain("switched off");
			expect(
				loggedLines(log).filter((l) => l.ask_refusal === "ASK_DISABLED"),
			).toHaveLength(1);
		} finally {
			log.mockRestore();
		}
		expect(modelCalls).toBe(0);
		expect(edits).toHaveLength(0);
	});

	it("refuses at the global question limit", async () => {
		const other = await makeUser();
		await seedAiUsage("ask", other.userId, "-1 minute", 9000);
		await withVar("GLOBAL_QUERY_ASKS_PER_HOUR", "1", async () => {
			const content = expectEphemeral(await ask("How many seats are there?"));
			expect(content).toContain("busy this hour");
			expect(modelCalls).toBe(0);
		});
	});

	it("refuses at the per-account hourly limit, cached answers included", async () => {
		await withVar("PER_USER_DISCORD_ASKS_PER_HOUR", "1", async () => {
			replies = [() => toolReply(SEATS)];
			expectDeferred(await ask("How many seats are there?"));
			await waitForEdits();
			// The event is recorded without being awaited.
			await pollUntil(async () => (await askEvents(alice.userId)) === 1);

			const log = vi.spyOn(console, "log").mockImplementation(() => {});
			try {
				const content = expectEphemeral(await ask("How many seats are there?"));
				expect(content).toContain("in the last hour");
				expect(
					loggedLines(log).filter(
						(l) => l.ask_refusal === "RATE_LIMIT_DISCORD_ASK",
					),
				).toHaveLength(1);
			} finally {
				log.mockRestore();
			}
			expect(edits).toHaveLength(1);
			expect(await askEvents(alice.userId)).toBe(1);
		});
	});
});

describe("a suggestion's Show button", () => {
	// Ask an unsupported question, and return the message its refusal sends.
	async function suggest(): Promise<Edit["message"]> {
		replies = [
			() =>
				toolReply({
					kind: "unsupported",
					reason: "No weather data.",
					suggestions: [SEATS_BY_NATION],
				}),
		];
		expectDeferred(await ask("What was the weather?"));
		await waitForEdits();
		await pollUntil(async () => (await askEvents(alice.userId)) === 1);
		return edits[0].message;
	}

	async function click(
		message: Edit["message"],
		discordId: string,
		over: Record<string, unknown> = {},
	): Promise<InteractionResponse> {
		const res = await signed({
			type: 3,
			token: `token-${++tokens}`,
			guild_id: GUILD_ID,
			member: { user: { id: discordId } },
			data: { component_type: 2, custom_id: "show:0" },
			message,
			...over,
		});
		expect(res.status).toBe(200);
		return res.json<InteractionResponse>();
	}

	it("posts the answer for another member, with no model call", async () => {
		const message = await suggest();
		const bob = await makeUser();
		expectDeferred(await click(message, bob.discordId));
		await waitForEdits(2);

		expect(edits[1].token).toBe(`token-${tokens}`);
		expect(texts(edits[1])).toEqual(["**Matches played by nation**"]);
		expect(imageUrls(edits[1])).toEqual(["attachment://chart.png"]);
		expect(modelCalls).toBe(1);
		expect(await ledger()).toHaveLength(1);
		await pollUntil(async () => (await askEvents(bob.userId)) === 1);
		expect(await askEvents(bob.userId)).toBe(1);
		expect(await askEvents(alice.userId)).toBe(1);
	});

	it("works while the off switch is set, and logs the suggestion", async () => {
		const message = await suggest();
		await env.SESSIONS_KV.put(ASK_DISABLED_KEY, "1");
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		try {
			expectDeferred(await click(message, alice.discordId));
			await waitForEdits(2);
			expect(
				loggedLines(log).filter((l) => l.ask_suggestion_shown !== undefined),
			).toMatchObject([
				{
					ask_suggestion_shown:
						"source=player_summaries&dim=nation&measure=seats",
				},
			]);
		} finally {
			log.mockRestore();
		}
		expect(imageUrls(edits[1])).toEqual(["attachment://chart.png"]);
	});

	it("refuses a suggestion whose selection no longer parses", async () => {
		const message = await suggest();
		const stale = JSON.parse(
			JSON.stringify(message).replace("measure=seats", "measure=retired"),
		) as Edit["message"];
		expect(expectEphemeral(await click(stale, alice.discordId))).toContain(
			"can't be shown",
		);
		expect(edits).toHaveLength(1);
		expect(await askEvents(alice.userId)).toBe(1);
	});

	it("says the suggestion can't be shown when its answer fails to send", async () => {
		const message = await suggest();
		editStatuses = [400];
		expectDeferred(await click(message, alice.discordId));
		await waitForEdits(3);
		expect(edits[2].message.content).toBe(
			"This suggestion can't be shown right now",
		);
	});

	it("counts against the hourly limit", async () => {
		const message = await suggest();
		await withVar("PER_USER_DISCORD_ASKS_PER_HOUR", "1", async () => {
			const content = expectEphemeral(await click(message, alice.discordId));
			expect(content).toContain("in the last hour");
		});
		expect(edits).toHaveLength(1);
	});

	it("refuses another server, a member with no account and an unreadable suggestion", async () => {
		const message = await suggest();
		expectEphemeral(
			await click(message, alice.discordId, {
				guild_id: "5200000000000000099",
			}),
		);
		expect(
			expectEphemeral(await click(message, "5200000000000000777")),
		).toContain("Sign in at");
		expect(
			expectEphemeral(
				await click(message, alice.discordId, {
					data: { custom_id: "show:9" },
				}),
			),
		).toContain("can't be shown");
		expect(edits).toHaveLength(1);
		expect(await askEvents(alice.userId)).toBe(1);
	});
});

describe("a refusal after the deferred message", () => {
	it("says so in the channel when the month's AI budget is spent", async () => {
		// 4M uncached input tokens at $0.30/M: $1.20 against a $1 budget.
		const other = await makeUser();
		await seedAiUsage("ask", other.userId, "start of month", 4_000_000);
		await withVar("AI_MONTHLY_BUDGET_USD", "1", async () => {
			const log = vi.spyOn(console, "log").mockImplementation(() => {});
			try {
				expectDeferred(await ask("How many seats are there?"));
				expect(await expectPublicRefusal()).toContain(
					"paused until next month",
				);
				expect(modelCalls).toBe(0);
				expect(
					loggedLines(log).filter((l) => l.event === "discord_ask_refused"),
				).toMatchObject([{ ask_refusal: "RATE_LIMIT_ASK_BUDGET" }]);
			} finally {
				log.mockRestore();
			}
		});
	});

	it("passes on the model's reason for an unsupported question, escaped", async () => {
		replies = [
			() => toolReply({ kind: "unsupported", reason: "No *weather* data." }),
		];
		expectDeferred(await ask("What was the weather?"));
		expect(await expectPublicRefusal()).toBe(
			"Explore can't answer that. No \\*weather\\* data.",
		);
	});

	it("links an unsupported question's suggestions and logs them", async () => {
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		try {
			replies = [
				() =>
					toolReply({
						kind: "unsupported",
						reason: "No weather data.",
						suggestions: [SEATS_BY_NATION],
					}),
			];
			expectDeferred(await ask("What was the weather?"));
			await waitForEdits();
			const canonical = "source=player_summaries&dim=nation&measure=seats";
			const section = blocks(edits[0])[1];
			expect(section.components?.[0].content).toContain(
				`(${env.FRONTEND_ORIGIN}/stats/explore?${canonical})`,
			);
			expect(section.accessory).toMatchObject({
				label: "Show",
				custom_id: "show:0",
			});
			expect(
				loggedLines(log).filter((l) => l.event === "discord_ask_refused"),
			).toMatchObject([
				{
					ask_refusal: "ASK_UNSUPPORTED",
					ask_unsupported_reason: "No weather data.",
					ask_suggestions: [canonical],
				},
			]);
		} finally {
			log.mockRestore();
		}
	});

	it("says so when both replies fail a check", async () => {
		const bad = { ...SEATS_BY_NATION, dimensions: ["no_such_dimension"] };
		replies = [() => toolReply(bad), () => toolReply(bad)];
		expectDeferred(await ask("Which nations are played?"));
		expect(await expectPublicRefusal()).toMatch(
			/^Couldn't turn that into a query\. /,
		);
		expect(modelCalls).toBe(2);
	});

	it("says so when the model call fails", async () => {
		expectDeferred(await ask("How many seats are there?"));
		expect(await expectPublicRefusal()).toContain("unavailable right now");
	});

	it("says so when the query fails", async () => {
		// Answered once, so the second ask is a cache hit and the only read
		// left to fail is the query itself.
		replies = [() => toolReply(SEATS)];
		expectDeferred(await ask("How many seats are there?"));
		await waitForEdits(1);

		const db = env.SHARE_DB;
		(env as unknown as { SHARE_DB: unknown }).SHARE_DB = new Proxy(db, {
			get(target, key) {
				if (key === "prepare") {
					return (sql: string) => {
						// The compiled question selects its measure under this alias.
						if (sql.includes(" AS value")) throw new Error("d1 down");
						return target.prepare(sql);
					};
				}
				const value = Reflect.get(target, key) as unknown;
				return typeof value === "function" ? value.bind(target) : value;
			},
		});
		try {
			expectDeferred(await ask("How many seats are there?"));
			await waitForEdits(2);
		} finally {
			(env as unknown as { SHARE_DB: unknown }).SHARE_DB = db;
		}
		expect(edits[1].message.content).toBe("Query failed");
		expect(edits[1].message.components).toBeUndefined();
	});

	it("retries the answer while Discord has not created the message", async () => {
		replies = [() => toolReply(SEATS)];
		editStatuses = [404, 404];
		expectDeferred(await ask("How many seats are there?"));
		await waitForEdits(3);
		for (const { message } of edits) expect(message.components).toHaveLength(1);
	});

	it("gives up on an answer that keeps getting a 404", async () => {
		replies = [() => toolReply(SEATS)];
		editStatuses = [404, 404, 404, 404, 404];
		expectDeferred(await ask("How many seats are there?"));
		await waitForEdits(6);
		for (const { message } of edits.slice(0, 5)) {
			expect(message.components).toHaveLength(1);
		}
		expect(edits[5].message.content).toContain("unavailable right now");
	}, 15_000);

	it("edits the message with a refusal when Discord refuses the answer", async () => {
		replies = [() => toolReply(SEATS)];
		editStatuses = [400];
		expectDeferred(await ask("How many seats are there?"));
		await waitForEdits(2);
		expect(edits[0].message.components).toHaveLength(1);
		expect(edits[1].message.content).toContain("unavailable right now");
	});
});
