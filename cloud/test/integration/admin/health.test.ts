// Integration tests for GET /v1/admin/health, the admin Health tab
// (cloud/src/admin-health.ts).
//
// The windows are the subject, so most rows are seeded straight into both
// tables with timestamps either side of each cutoff. One refused download goes
// through the real download path instead, which pins the read to what the two
// writers actually record: the `download` event and the security_events row
// with its error code.

import { applyD1Migrations, env } from "cloudflare:test";
import { nanoid } from "nanoid";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { HEALTH_RECENT_FAILURES } from "../../../src/admin-health";
import { expectErrorCode, expectOk } from "../../helpers/assertions";
import { makeSiteAdmin, makeUser, type TestUser } from "../../helpers/builders";
import { pollUntil } from "../../helpers/poll";
import { postMultipart, request } from "../../helpers/requests";
import { buildUploadFormData } from "../../helpers/save-blob";

const PATH = "/v1/admin/health";

interface GameFields {
	display_name: string | null;
	game_name: string | null;
	user_nation: string | null;
	total_turns: number | null;
}

interface HealthBody {
	server_errors: {
		route: string;
		status: number;
		error_code: string | null;
		last_24h: number;
		last_7d: number;
		recent: { ts: string; request_id: string; path: string | null }[];
	}[];
	refused_downloads: {
		game_id: string | null;
		challenge_id: string | null;
		game: GameFields | null;
		challenge: { number: number; title: string } | null;
		refused: string;
		last_24h: number;
		last_7d: number;
	}[];
}

// One site admin for the file: users.discord_id is unique, and the Worker
// recognizes exactly one.
let admin: TestUser;

beforeAll(async () => {
	await applyD1Migrations(env.SHARE_DB, env.TEST_MIGRATIONS);
	await applyD1Migrations(env.SECURITY_DB, env.TEST_SECURITY_MIGRATIONS);
	admin = await makeSiteAdmin();
});

// Rows written by one case are visible to the next in this file, and every
// case asserts on whole lists, so each starts from empty tables.
beforeEach(async () => {
	await env.SECURITY_DB.prepare("DELETE FROM security_events").run();
	await env.SHARE_DB.prepare(
		"DELETE FROM events WHERE event_type = 'download'",
	).run();
});

async function health(): Promise<HealthBody> {
	return expectOk<HealthBody>(await request.get({ path: PATH, as: admin }));
}

// A security_events row `hoursAgo` hours old, in the tee's own ts format.
// Returns the entry the tab's recent list should hold for it.
async function seedSecurityEvent(row: {
	route: string;
	status: number;
	reason: string;
	hoursAgo: number;
	errorCode?: string;
	path?: string;
}): Promise<{ ts: string; request_id: string; path: string | null }> {
	const ts = new Date(Date.now() - row.hoursAgo * 3_600_000).toISOString();
	const requestId = nanoid();
	const meta = {
		...(row.path ? { raw_path: row.path } : {}),
		...(row.errorCode ? { error_code: row.errorCode } : {}),
	};
	await env.SECURITY_DB.prepare(
		`INSERT INTO security_events (ts, route, status, reason, actor_ip, request_id, meta)
		 VALUES (?, ?, ?, ?, NULL, ?, ?)`,
	)
		.bind(
			ts,
			row.route,
			row.status,
			row.reason,
			requestId,
			Object.keys(meta).length > 0 ? JSON.stringify(meta) : null,
		)
		.run();
	return { ts, request_id: requestId, path: row.path ?? null };
}

// A `download` event `hoursAgo` hours old, shaped as the download handlers write it.
async function seedDownload(row: {
	gameId?: string;
	challengeId?: string;
	refused: boolean;
	hoursAgo: number;
}): Promise<void> {
	const metadata = {
		...(row.challengeId ? { challenge_id: row.challengeId } : {}),
		...(row.refused ? { size: 0, refused: "SAVE_UNREADABLE" } : { size: 100 }),
	};
	await env.SHARE_DB.prepare(
		`INSERT INTO events (event_type, game_id, user_id, metadata, created_at)
		 VALUES ('download', ?, ?, ?, datetime('now', ?))`,
	)
		.bind(
			row.gameId ?? null,
			admin.userId,
			JSON.stringify(metadata),
			`-${row.hoursAgo} hours`,
		)
		.run();
}

// Uploads a save as `owner`, makes it public, and returns its id.
async function publicGame(owner: TestUser): Promise<string> {
	const form = await buildUploadFormData({ winnerIndex: 0 });
	const { game_id } = await expectOk<{ game_id: string }>(
		await postMultipart({ path: "/v1/games", form, as: owner }),
	);
	await env.SHARE_DB.prepare("UPDATE games SET is_public = 1 WHERE game_id = ?")
		.bind(game_id)
		.run();
	return game_id;
}

// The game as the endpoint's join should name it.
async function gameFields(gameId: string): Promise<GameFields | null> {
	return env.SHARE_DB.prepare(
		`SELECT display_name, game_name, user_nation, total_turns
		 FROM games WHERE game_id = ?`,
	)
		.bind(gameId)
		.first<GameFields>();
}

async function seedChallenge(number: number, title: string): Promise<string> {
	const challengeId = nanoid();
	await env.SHARE_DB.prepare(
		`INSERT INTO challenges (challenge_id, number, title, created_by, closes_at,
		   setup, objectives, criteria, map_r2_key, map_file_hash, map_size_bytes)
		 VALUES (?, ?, ?, ?, datetime('now', '+7 days'), '{}', '[]', '[]', ?, 'hash', 0)`,
	)
		.bind(
			challengeId,
			number,
			title,
			admin.userId,
			`challenges/${challengeId}/map.zip`,
		)
		.run();
	return challengeId;
}

describe("GET /v1/admin/health — gate", () => {
	it("is a 404 for an anonymous caller and for a signed-in non-admin", async () => {
		await expectErrorCode(await request.get({ path: PATH }), {
			status: 404,
			code: "NOT_FOUND",
		});
		await expectErrorCode(
			await request.get({ path: PATH, as: await makeUser() }),
			{ status: 404, code: "NOT_FOUND" },
		);
	});
});

describe("GET /v1/admin/health — server errors", () => {
	it("is empty when nothing failed", async () => {
		expect(await health()).toEqual({
			server_errors: [],
			refused_downloads: [],
		});
	});

	it("counts 5xx rows by route, status and error code over 24 hours and 7 days", async () => {
		const download = "GET /v1/games/:id/download";
		// Coded: one inside 24 hours, one inside 7 days, one past both.
		const coded = [];
		for (const hoursAgo of [1, 30, 9 * 24]) {
			coded.push(
				await seedSecurityEvent({
					route: download,
					status: 500,
					reason: "server_error",
					hoursAgo,
					errorCode: "SAVE_UNREADABLE",
					path: `/v1/games/seeded-${hoursAgo}/download`,
				}),
			);
		}
		// The same route with no code: the safety-net 500. No path either, as on
		// a row written before paths were recorded.
		const uncoded = await seedSecurityEvent({
			route: download,
			status: 500,
			reason: "server_error",
			hoursAgo: 2,
		});
		// A 5xx recorded under a route-scoped reason still counts: the read is
		// on status, not on reason.
		const devLogin = await seedSecurityEvent({
			route: "POST /v1/auth/dev/login",
			status: 503,
			reason: "dev_login_probe",
			hoursAgo: 3,
		});
		// Not 5xx.
		await seedSecurityEvent({
			route: download,
			status: 429,
			reason: "rate_limited",
			hoursAgo: 1,
		});
		await seedSecurityEvent({
			route: "GET /v1/admin/*",
			status: 404,
			reason: "admin_probe",
			hoursAgo: 1,
		});

		expect((await health()).server_errors).toEqual([
			{
				route: download,
				status: 500,
				error_code: "SAVE_UNREADABLE",
				last_24h: 1,
				last_7d: 2,
				recent: coded.slice(0, 2),
			},
			{
				route: download,
				status: 500,
				error_code: null,
				last_24h: 1,
				last_7d: 1,
				recent: [uncoded],
			},
			{
				route: "POST /v1/auth/dev/login",
				status: 503,
				error_code: null,
				last_24h: 1,
				last_7d: 1,
				recent: [devLogin],
			},
		]);
	});
});

describe("GET /v1/admin/health — recent failures", () => {
	it("lists a group's latest failures, newest first, up to the cap", async () => {
		const seeded = [];
		// Seeded out of order, so insertion order can't pass for recency.
		for (const hoursAgo of [4, 1, 7, 2, 6, 3, 5]) {
			seeded.push({
				hoursAgo,
				entry: await seedSecurityEvent({
					route: "GET /v1/games/:id",
					status: 500,
					reason: "server_error",
					hoursAgo,
					path: `/v1/games/seeded-${hoursAgo}`,
				}),
			});
		}
		const [group] = (await health()).server_errors;
		expect(group.last_7d).toBe(7);
		expect(group.recent).toEqual(
			seeded
				.sort((a, b) => a.hoursAgo - b.hoursAgo)
				.slice(0, HEALTH_RECENT_FAILURES)
				.map((s) => s.entry),
		);
	});
});

describe("GET /v1/admin/health — refused downloads", () => {
	it("counts refused downloads by game or challenge over 24 hours and 7 days", async () => {
		const gameId = await publicGame(await makeUser());
		const challengeId = await seedChallenge(9461, "Health check");
		const deletedGameId = nanoid();
		const deletedChallengeId = nanoid();

		// The game: one inside 24 hours, one inside 7 days, one past both, and
		// a download that was served.
		for (const hoursAgo of [1, 30, 8 * 24]) {
			await seedDownload({ gameId, refused: true, hoursAgo });
		}
		await seedDownload({ gameId, refused: false, hoursAgo: 1 });
		// A challenge map, twice inside 24 hours.
		for (const hoursAgo of [1, 2]) {
			await seedDownload({ challengeId, refused: true, hoursAgo });
		}
		// Rows for a game and a challenge that have since been deleted.
		await seedDownload({ gameId: deletedGameId, refused: true, hoursAgo: 40 });
		await seedDownload({
			challengeId: deletedChallengeId,
			refused: true,
			hoursAgo: 40,
		});

		// Highest 7-day count first, then 24-hour count, then the ids, where
		// NULL sorts first: a challenge row ahead of a game row on a tie.
		expect((await health()).refused_downloads).toEqual([
			{
				game_id: null,
				challenge_id: challengeId,
				game: null,
				challenge: { number: 9461, title: "Health check" },
				refused: "SAVE_UNREADABLE",
				last_24h: 2,
				last_7d: 2,
			},
			{
				game_id: gameId,
				challenge_id: null,
				game: await gameFields(gameId),
				challenge: null,
				refused: "SAVE_UNREADABLE",
				last_24h: 1,
				last_7d: 2,
			},
			{
				game_id: null,
				challenge_id: deletedChallengeId,
				game: null,
				challenge: null,
				refused: "SAVE_UNREADABLE",
				last_24h: 0,
				last_7d: 1,
			},
			{
				game_id: deletedGameId,
				challenge_id: null,
				game: null,
				challenge: null,
				refused: "SAVE_UNREADABLE",
				last_24h: 0,
				last_7d: 1,
			},
		]);
	});
});

describe("GET /v1/admin/health — a real refused download", () => {
	it("shows in both lists, with the 5xx under its error code", async () => {
		const owner = await makeUser();
		const viewer = await makeUser();
		const gameId = await publicGame(owner);
		await env.SHARE_BUCKET.put(
			`saves/${gameId}.zip`,
			new TextEncoder().encode("not a zip archive"),
		);
		const path = `/v1/games/${gameId}/download`;
		const refused = await request.get({ path, as: viewer });
		const requestId = refused.headers.get("X-Request-Id");
		await expectErrorCode(refused, { status: 500, code: "SAVE_UNREADABLE" });

		// Both writes are deferred past the response; poll for each.
		await pollUntil(async () => {
			const body = await health();
			return body.server_errors.length > 0 && body.refused_downloads.length > 0;
		});
		const body = await health();
		expect(body.server_errors).toEqual([
			{
				route: "GET /v1/games/:id/download",
				status: 500,
				error_code: "SAVE_UNREADABLE",
				last_24h: 1,
				last_7d: 1,
				recent: [{ ts: expect.any(String), request_id: requestId, path }],
			},
		]);
		expect(body.refused_downloads).toEqual([
			{
				game_id: gameId,
				challenge_id: null,
				game: await gameFields(gameId),
				challenge: null,
				refused: "SAVE_UNREADABLE",
				last_24h: 1,
				last_7d: 1,
			},
		]);
	});
});
