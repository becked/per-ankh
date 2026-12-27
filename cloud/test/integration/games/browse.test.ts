// GET /v1/games/browse and GET /v1/users/me/latest-public-game — the games list across uploaders: which games each
// list holds, the search rule, the filters, the sort and pages, both budgets
// and the cache posture.
//
// Every test tags its games with a token of its own and searches for it, or
// reads only the ids it seeded, so games other tests leave public don't reach
// its assertions.

import { applyD1Migrations, env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { nanoid } from "nanoid";
import { ANON_READS_PER_HOUR } from "../../../src/games";
import { GAME_LIST_VIEW_PER_USER_PER_HOUR } from "../../../src/games-browse";
import { expectErrorCode, expectOk } from "../../helpers/assertions";
import { makeUser, type TestUser } from "../../helpers/builders";
import { pollUntil } from "../../helpers/poll";
import { request } from "../../helpers/requests";
import {
	ipHeaders,
	seedEvents,
	seedUserEvents,
} from "../../helpers/rate-limit";

beforeAll(async () => {
	await applyD1Migrations(env.SHARE_DB, env.TEST_MIGRATIONS);
});

interface SeedOpts {
	readonly gameName?: string;
	readonly displayName?: string | null;
	readonly isPublic?: boolean;
	readonly mapClass?: string | null;
	readonly mapSize?: string | null;
	readonly totalTurns?: number;
	readonly saveDate?: string;
	readonly seats?: readonly {
		name: string;
		nation: string;
		isHuman?: boolean;
	}[];
}

async function seed(user: TestUser, opts: SeedOpts = {}): Promise<string> {
	const gameId = nanoid(21);
	await env.SHARE_DB.prepare(
		`INSERT INTO games (
			game_id, user_id, xml_game_id, total_turns, file_hash,
			game_name, display_name, save_date, map_class, map_size, is_public,
			blob_version, blob_size_bytes, parser_version
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 2, 1024, '2.5.0')`,
	)
		.bind(
			gameId,
			user.userId,
			nanoid(36),
			opts.totalTurns ?? 50,
			nanoid(64),
			opts.gameName ?? "Game",
			opts.displayName ?? null,
			opts.saveDate ?? "2026-06-01T00:00:00Z",
			opts.mapClass ?? null,
			opts.mapSize ?? null,
			(opts.isPublic ?? true) ? 1 : 0,
		)
		.run();
	for (const [i, seat] of (opts.seats ?? []).entries()) {
		await env.SHARE_DB.prepare(
			`INSERT INTO player_summaries (
				game_id, player_index, player_name, nation, is_human, is_uploader
			) VALUES (?, ?, ?, ?, ?, ?)`,
		)
			.bind(
				gameId,
				i,
				seat.name,
				seat.nation,
				(seat.isHuman ?? true) ? 1 : 0,
				i === 0 ? 1 : 0,
			)
			.run();
	}
	return gameId;
}

interface BrowseBody {
	games: { game_id: string; players: { player_name: string }[] }[];
	total: number;
	page_size: number;
}

async function browse(
	query: string,
	as?: TestUser,
	headers: Record<string, string> = {},
): Promise<Response> {
	if (Object.keys(headers).length === 0) {
		return request.get({ path: `/v1/games/browse?${query}`, as });
	}
	return SELF.fetch(`http://test/v1/games/browse?${query}`, {
		headers: {
			Origin: "http://localhost:1420",
			...(as ? { Cookie: `session=${as.sessionToken}` } : {}),
			...headers,
		},
	});
}

async function ids(query: string, as?: TestUser): Promise<string[]> {
	const body = await expectOk<BrowseBody>(await browse(query, as));
	return body.games.map((g) => g.game_id);
}

function tag(): string {
	return `t${nanoid(10).replace(/[-_]/g, "x").toLowerCase()}`;
}

// Makes a game a challenge run.
async function submitToChallenge(
	owner: TestUser,
	gameId: string,
): Promise<void> {
	const t = tag();
	await env.SHARE_DB.prepare(
		`INSERT INTO challenges (challenge_id, number, title, created_by, closes_at, setup, objectives, criteria, map_r2_key, map_file_hash, map_size_bytes)
		 VALUES (?, ?, 'Browse fixture', ?, datetime('now', '+30 days'), '{}', '[]', '[]', 'challenges/x/map.zip', 'hash', 1)`,
	)
		.bind(`ch_${t}`, Math.floor(Math.random() * 1e9), owner.userId)
		.run();
	await env.SHARE_DB.prepare(
		`INSERT INTO challenge_submissions (submission_id, challenge_id, game_id, user_id, score_turn, verdict)
		 VALUES (?, ?, ?, ?, 50, '{}')`,
	)
		.bind(`sub_${t}`, `ch_${t}`, gameId, owner.userId)
		.run();
}

describe("the lists", () => {
	it("everyone holds public games only, without challenge runs", async () => {
		const owner = await makeUser();
		const t = tag();
		const shown = await seed(owner, { gameName: `${t} a` });
		await seed(owner, { gameName: `${t} b`, isPublic: false });
		const run = await seed(owner, { gameName: `${t} c` });
		await submitToChallenge(owner, run);

		expect(await ids(`q=${t}`)).toEqual([shown]);
		// The owner's own view of the everyone list is the same list.
		expect(await ids(`q=${t}`, owner)).toEqual([shown]);
	});

	it("yours holds the caller's own games, private ones included", async () => {
		const owner = await makeUser();
		const other = await makeUser();
		const t = tag();
		const pub = await seed(owner, {
			gameName: `${t} a`,
			saveDate: "2026-06-02",
		});
		const priv = await seed(owner, {
			gameName: `${t} b`,
			isPublic: false,
			saveDate: "2026-06-01",
		});
		await seed(other, { gameName: `${t} c` });

		expect(await ids(`list=yours&q=${t}`, owner)).toEqual([pub, priv]);
	});

	it("both holds every public game and the caller's private ones", async () => {
		const owner = await makeUser();
		const other = await makeUser();
		const t = tag();
		const mine = await seed(owner, {
			gameName: `${t} a`,
			isPublic: false,
			saveDate: "2026-06-03",
		});
		const theirs = await seed(other, {
			gameName: `${t} b`,
			saveDate: "2026-06-02",
		});
		await seed(other, { gameName: `${t} c`, isPublic: false });

		expect(await ids(`list=both&q=${t}`, owner)).toEqual([mine, theirs]);
	});

	it("refuses yours and both without a session, and an unknown list", async () => {
		await expectErrorCode(await browse("list=yours"), {
			status: 401,
			code: "UNAUTHORIZED",
		});
		await expectErrorCode(await browse("list=both"), {
			status: 401,
			code: "UNAUTHORIZED",
		});
		await expectErrorCode(await browse("list=all"), {
			status: 400,
			code: "INVALID_LIST",
		});
	});
});

describe("the search", () => {
	it("matches the game's name and the owner's rename", async () => {
		const owner = await makeUser();
		const t = tag();
		const named = await seed(owner, { gameName: `${t} by name` });
		const renamed = await seed(owner, {
			gameName: "Plain",
			displayName: `${t} renamed`,
		});
		expect(new Set(await ids(`q=${t.toUpperCase()}`))).toEqual(
			new Set([named, renamed]),
		);
	});

	it("matches the uploader's name, through an alias", async () => {
		const t = tag();
		const owner = await makeUser({ alias: `Alias ${t}` });
		const game = await seed(owner);
		expect(await ids(`q=${t}`)).toEqual([game]);
	});

	it("matches any seat's player name", async () => {
		const owner = await makeUser();
		const t = tag();
		const game = await seed(owner, {
			seats: [
				{ name: "Uploader", nation: "NATION_ROME" },
				{ name: `Opponent ${t}`, nation: "NATION_EGYPT" },
			],
		});
		expect(await ids(`q=${t}`)).toEqual([game]);
	});

	it("matches a seat's nation by its name or its token's words, not the prefix", async () => {
		// Read through the owner's own list, so other tests' games stay out.
		const owner = await makeUser();
		const hatti = await seed(owner, {
			seats: [
				{ name: "Uploader", nation: "NATION_ROME" },
				{ name: "Opponent", nation: "NATION_HITTITE" },
			],
		});

		expect(await ids("list=yours&q=hatti", owner)).toEqual([hatti]);
		expect(await ids("list=yours&q=ROME", owner)).toEqual([hatti]);
		// The token's own words find a renamed nation too, but its prefix is
		// not one of them.
		expect(await ids("list=yours&q=hittite", owner)).toEqual([hatti]);
		expect(await ids("list=yours&q=nation", owner)).toEqual([]);
	});

	it("reads % and _ as literal characters", async () => {
		const owner = await makeUser();
		const t = tag();
		await seed(owner, { gameName: `${t} plain` });
		expect(await ids(`q=${t}%25`)).toEqual([]);
		expect(await ids(`q=${t}_`)).toEqual([]);
	});
});

describe("the filters", () => {
	it("nation matches any seat", async () => {
		const owner = await makeUser();
		const t = tag();
		const game = await seed(owner, {
			gameName: t,
			seats: [
				{ name: "Uploader", nation: "NATION_ROME" },
				{ name: "Opponent", nation: "NATION_PERSIA" },
			],
		});
		await seed(owner, {
			gameName: t,
			seats: [{ name: "Uploader", nation: "NATION_ROME" }],
		});
		expect(await ids(`q=${t}&nation=NATION_PERSIA`)).toEqual([game]);
	});

	it("map selects every value a script is stored under, and Random", async () => {
		const owner = await makeUser();
		const t = tag();
		const current = await seed(owner, {
			gameName: t,
			mapClass: "MAPCLASS_MapScriptInlandSea2",
			saveDate: "2026-06-02",
		});
		const superseded = await seed(owner, {
			gameName: t,
			mapClass: "MAPCLASS_MapScriptInlandSea",
			saveDate: "2026-06-01",
		});
		const random = await seed(owner, {
			gameName: t,
			mapClass: "MAPCLASS_RANDOM",
		});
		await seed(owner, { gameName: t, mapClass: null });

		expect(await ids(`q=${t}&map=MAPCLASS_MapScriptInlandSea2`)).toEqual([
			current,
			superseded,
		]);
		expect(await ids(`q=${t}&map=MAPCLASS_RANDOM`)).toEqual([random]);
	});

	it("size matches the map size", async () => {
		const owner = await makeUser();
		const t = tag();
		const tiny = await seed(owner, { gameName: t, mapSize: "MAPSIZE_TINY" });
		await seed(owner, { gameName: t, mapSize: "MAPSIZE_SMALLEST" });
		expect(await ids(`q=${t}&size=MAPSIZE_TINY`)).toEqual([tiny]);
	});

	it("Tiny also selects the older MAPSIZE_DUEL spelling", async () => {
		const owner = await makeUser();
		const t = tag();
		const tiny = await seed(owner, { gameName: t, mapSize: "MAPSIZE_TINY" });
		const duel = await seed(owner, { gameName: t, mapSize: "MAPSIZE_DUEL" });
		expect(new Set(await ids(`q=${t}&size=MAPSIZE_TINY`))).toEqual(
			new Set([tiny, duel]),
		);
	});

	it("mode matches the roster's composition, and an unknown one filters nothing", async () => {
		const owner = await makeUser();
		const t = tag();
		const human = { name: "Human", nation: "NATION_ROME" };
		const ai = { name: "AI", nation: "NATION_GREECE", isHuman: false };
		const duel = await seed(owner, { gameName: t, seats: [human, human] });
		const ffa = await seed(owner, {
			gameName: t,
			seats: [human, human, human],
		});
		const solo = await seed(owner, { gameName: t, seats: [human, ai] });
		// Two humans and an AI are none of the three modes.
		const mixed = await seed(owner, {
			gameName: t,
			seats: [human, human, ai],
		});
		expect(await ids(`q=${t}&mode=duel`)).toEqual([duel]);
		expect(await ids(`q=${t}&mode=ffa`)).toEqual([ffa]);
		expect(await ids(`q=${t}&mode=single_player`)).toEqual([solo]);
		expect(new Set(await ids(`q=${t}&mode=NETWORK`))).toEqual(
			new Set([duel, ffa, solo, mixed]),
		);
	});
});

describe("the sort and pages", () => {
	it("sorts by turns and falls back to newest first", async () => {
		const owner = await makeUser();
		const t = tag();
		const long = await seed(owner, {
			gameName: t,
			totalTurns: 200,
			saveDate: "2026-06-01",
		});
		const short = await seed(owner, {
			gameName: t,
			totalTurns: 40,
			saveDate: "2026-06-02",
		});
		expect(await ids(`q=${t}&sort=turns_desc`)).toEqual([long, short]);
		expect(await ids(`q=${t}&sort=turns_asc`)).toEqual([short, long]);
		expect(await ids(`q=${t}&sort=date_asc`)).toEqual([long, short]);
		// An order the profile's list offers and this one doesn't.
		expect(await ids(`q=${t}&sort=name_asc`)).toEqual([short, long]);
	});

	it("serves 20 to a page with the whole count", async () => {
		const owner = await makeUser();
		const t = tag();
		const seeded: string[] = [];
		for (let i = 0; i < 23; i++) {
			seeded.push(
				await seed(owner, {
					gameName: t,
					saveDate: `2026-05-${String(i + 1).padStart(2, "0")}`,
				}),
			);
		}
		const newestFirst = [...seeded].reverse();

		const first = await expectOk<BrowseBody>(await browse(`q=${t}`));
		expect(first.total).toBe(23);
		expect(first.page_size).toBe(20);
		expect(first.games.map((g) => g.game_id)).toEqual(newestFirst.slice(0, 20));

		expect(await ids(`q=${t}&page=2`)).toEqual(newestFirst.slice(20));
		expect(await ids(`q=${t}&page=0`)).toEqual(newestFirst.slice(0, 20));
		// Page 1e20 would make an offset outside SQLite's integer range. Any
		// page past the safe integers reads as page 1.
		expect(await ids(`q=${t}&page=1e20`)).toEqual(newestFirst.slice(0, 20));
	});

	it("carries the card's roster", async () => {
		const owner = await makeUser();
		const t = tag();
		await seed(owner, {
			gameName: t,
			seats: [{ name: "Uploader", nation: "NATION_ROME" }],
		});
		const body = await expectOk<BrowseBody>(await browse(`q=${t}`));
		expect(body.games[0].players.map((p) => p.player_name)).toEqual([
			"Uploader",
		]);
	});
});

describe("the budgets", () => {
	it("spends anon_read per IP when signed out", async () => {
		const ip = `10.9.${Math.floor(Math.random() * 250)}.1`;
		expect((await browse("", undefined, ipHeaders(ip))).status).toBe(200);
		const spent = async () =>
			(
				await env.SHARE_DB.prepare(
					`SELECT COUNT(*) AS n FROM events WHERE event_type = 'anon_read' AND ip_address = ?`,
				)
					.bind(ip)
					.first<{ n: number }>()
			)?.n ?? 0;
		// The insert is fire-and-forget, so it may land after the response.
		await pollUntil(async () => (await spent()) >= 1);
		expect(await spent()).toBe(1);

		await seedEvents("anon_read", ip, ANON_READS_PER_HOUR);
		await expectErrorCode(await browse("", undefined, ipHeaders(ip)), {
			status: 429,
			code: "RATE_LIMIT",
		});
	});

	it("spends game_list_view per account when signed in", async () => {
		const user = await makeUser();
		const ip = `10.8.${Math.floor(Math.random() * 250)}.1`;
		expect((await browse("list=yours", user, ipHeaders(ip))).status).toBe(200);
		const spent = async () =>
			await env.SHARE_DB.prepare(
				`SELECT
				   SUM(event_type = 'game_list_view' AND user_id = ?) AS mine,
				   SUM(event_type = 'anon_read' AND ip_address = ?) AS ip
				 FROM events`,
			)
				.bind(user.userId, ip)
				.first<{ mine: number | null; ip: number | null }>();
		// The insert is fire-and-forget, so it may land after the response.
		await pollUntil(async () => ((await spent())?.mine ?? 0) >= 1);
		const after = await spent();
		expect(after?.mine).toBe(1);
		expect(after?.ip ?? 0).toBe(0);

		await seedUserEvents(
			"game_list_view",
			user.userId,
			GAME_LIST_VIEW_PER_USER_PER_HOUR,
		);
		await expectErrorCode(await browse("", user), {
			status: 429,
			code: "RATE_LIMIT_GAME_LIST",
		});
	});
});

describe("the cache posture", () => {
	it("stores everyone at the edge and keeps the session lists private", async () => {
		const user = await makeUser();
		expect((await browse("")).headers.get("Cache-Control")).toBe(
			"public, max-age=300, s-maxage=60",
		);
		expect(
			(await browse("list=yours", user)).headers.get("Cache-Control"),
		).toBe("private, no-store");
		expect((await browse("list=both", user)).headers.get("Cache-Control")).toBe(
			"private, no-store",
		);
	});
});

describe("GET /v1/users/me/latest-public-game", () => {
	const PATH = "/v1/users/me/latest-public-game";

	interface LatestBody {
		latest: { game: { game_id: string }; map_version: string } | null;
	}

	async function latest(as: TestUser): Promise<LatestBody["latest"]> {
		return (await expectOk<LatestBody>(await request.get({ path: PATH, as })))
			.latest;
	}

	it("refuses a signed-out caller", async () => {
		await expectErrorCode(await request.get({ path: PATH }), {
			status: 401,
			code: "UNAUTHORIZED",
		});
	});

	it("is null without a public game", async () => {
		const user = await makeUser();
		expect(await latest(user)).toBeNull();
		await seed(user, { isPublic: false });
		expect(await latest(user)).toBeNull();
	});

	it("skips a newer private game, challenge run and another user's game", async () => {
		const user = await makeUser();
		const other = await makeUser();
		await seed(user, { saveDate: "2026-06-01" });
		const shown = await seed(user, { saveDate: "2026-06-02" });
		await seed(user, { saveDate: "2026-06-03", isPublic: false });
		const run = await seed(user, { saveDate: "2026-06-04" });
		await submitToChallenge(user, run);
		await seed(other, { saveDate: "2026-06-05" });

		const res = await request.get({ path: PATH, as: user });
		expect(res.headers.get("Cache-Control")).toBe("private, no-store");
		const body = await expectOk<LatestBody>(res);
		const row = await env.SHARE_DB.prepare(
			"SELECT updated_at FROM games WHERE game_id = ?",
		)
			.bind(shown)
			.first<{ updated_at: string }>();
		expect(body.latest?.game.game_id).toBe(shown);
		expect(body.latest?.map_version).toBe(row?.updated_at);
	});

	it("spends game_list_view", async () => {
		const user = await makeUser();
		await latest(user);
		const spent = async () =>
			(
				await env.SHARE_DB.prepare(
					`SELECT COUNT(*) AS n FROM events WHERE event_type = 'game_list_view' AND user_id = ?`,
				)
					.bind(user.userId)
					.first<{ n: number }>()
			)?.n ?? 0;
		// The insert is fire-and-forget, so it may land after the response.
		await pollUntil(async () => (await spent()) >= 1);
		expect(await spent()).toBe(1);

		await seedUserEvents(
			"game_list_view",
			user.userId,
			GAME_LIST_VIEW_PER_USER_PER_HOUR,
		);
		await expectErrorCode(await request.get({ path: PATH, as: user }), {
			status: 429,
			code: "RATE_LIMIT_GAME_LIST",
		});
	});
});
