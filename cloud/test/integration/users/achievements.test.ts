// The profile's Achievements tab, end to end: the blob's player_achievements
// reaches the table migration 0063 adds on both writers (the upload and the
// admin reindex), and GET /v1/users/:user_id/achievements reads it back over
// the uploader's seat, under the same visibility rule as the stats bundle.
//
// Rows from one `it` persist into the next (one storage per file), so each
// case makes its own users and reads only their games.

import { applyD1Migrations, env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import type { EarnedAchievement } from "../../../src/achievements";
import { expectOk } from "../../helpers/assertions";
import { makeSiteAdmin, makeUser, type TestUser } from "../../helpers/builders";
import { postMultipart, request } from "../../helpers/requests";
import {
	buildUploadFormData,
	type UploadFixtureOpts,
} from "../../helpers/save-blob";

let admin: TestUser;

beforeAll(async () => {
	await applyD1Migrations(env.SHARE_DB, env.TEST_MIGRATIONS);
	admin = await makeSiteAdmin();
});

const NO_UNDO = "ACHIEVEMENT_VICTORY_NO_UNDO";
const WIN_1V1 = "ACHIEVEMENT_WIN_1V1";
const PLAY_FFA = "ACHIEVEMENT_PLAY_FFA";

async function upload(
	as: TestUser,
	opts: Partial<UploadFixtureOpts>,
	isPublic: boolean,
): Promise<string> {
	const form = await buildUploadFormData({
		winnerIndex: 0,
		parserVersion: "2.32.0",
		...opts,
	});
	const { game_id } = await expectOk<{ game_id: string }>(
		await postMultipart({ path: "/v1/games", form, as }),
	);
	await env.SHARE_DB.prepare("UPDATE games SET is_public = ? WHERE game_id = ?")
		.bind(isPublic ? 1 : 0, game_id)
		.run();
	return game_id;
}

async function rowsOf(gameId: string) {
	const rows = await env.SHARE_DB.prepare(
		`SELECT player_index, achievement, turn FROM player_achievements
		 WHERE game_id = ? ORDER BY player_index, achievement`,
	)
		.bind(gameId)
		.all<{ player_index: number; achievement: string; turn: number | null }>();
	return rows.results ?? [];
}

async function earned(
	userId: string,
	as?: TestUser,
): Promise<EarnedAchievement[]> {
	const body = await expectOk<{ achievements: EarnedAchievement[] }>(
		await request.get({ path: `/v1/users/${userId}/achievements`, as }),
	);
	return body.achievements;
}

describe("player_achievements indexing", () => {
	it("writes every seat's rows on upload, and rebuilds them on reindex", async () => {
		const owner = await makeUser({ discordUsername: "ach-index" });
		const gameId = await upload(
			owner,
			{
				achievements: [
					{ player: 0, achievement: NO_UNDO, turn: 12 },
					{ player: 0, achievement: WIN_1V1, turn: null },
					{ player: 1, achievement: PLAY_FFA, turn: 5 },
				],
			},
			true,
		);
		const expected = [
			{ player_index: 0, achievement: NO_UNDO, turn: 12 },
			{ player_index: 0, achievement: WIN_1V1, turn: null },
			{ player_index: 1, achievement: PLAY_FFA, turn: 5 },
		];
		expect(await rowsOf(gameId)).toEqual(expected);

		await env.SHARE_DB.prepare(
			"DELETE FROM player_achievements WHERE game_id = ?",
		)
			.bind(gameId)
			.run();
		await expectOk(
			await request.post({
				path: `/v1/admin/games/${gameId}/reindex`,
				as: admin,
			}),
		);
		expect(await rowsOf(gameId)).toEqual(expected);
	});

	it("writes no rows for a blob parsed before 2.32.0", async () => {
		const owner = await makeUser({ discordUsername: "ach-old-blob" });
		const gameId = await upload(owner, { parserVersion: "2.31.0" }, true);
		expect(await rowsOf(gameId)).toEqual([]);
	});
});

describe("GET /v1/users/:user_id/achievements", () => {
	it("lists the uploader seat's achievements with a count and the first game", async () => {
		const owner = await makeUser({ discordUsername: "ach-read" });
		const earlier = await upload(
			owner,
			{
				saveDate: "2026-03-01",
				achievements: [
					{ player: 0, achievement: WIN_1V1, turn: null },
					// The opponent's seat: never the owner's.
					{ player: 1, achievement: PLAY_FFA, turn: 5 },
				],
			},
			true,
		);
		const later = await upload(
			owner,
			{
				saveDate: "2026-04-01",
				achievements: [
					{ player: 0, achievement: WIN_1V1, turn: null },
					{ player: 0, achievement: NO_UNDO, turn: 40 },
				],
			},
			true,
		);

		// Ordered by zType: ACHIEVEMENT_VICTORY_* before ACHIEVEMENT_WIN_*.
		expect(await earned(owner.userId, owner)).toEqual([
			{
				achievement: NO_UNDO,
				game_count: 1,
				first: expect.objectContaining({ game_id: later, turn: 40 }),
			},
			{
				achievement: WIN_1V1,
				game_count: 2,
				first: expect.objectContaining({
					game_id: earlier,
					save_date: "2026-03-01",
					turn: null,
				}),
			},
		]);
	});

	it("shows a visitor only what the public games earned", async () => {
		const owner = await makeUser({ discordUsername: "ach-private" });
		const visitor = await makeUser({ discordUsername: "ach-visitor" });
		await upload(
			owner,
			{ achievements: [{ player: 0, achievement: WIN_1V1, turn: null }] },
			true,
		);
		await upload(
			owner,
			{ achievements: [{ player: 0, achievement: NO_UNDO, turn: 30 }] },
			false,
		);

		const own = await earned(owner.userId, owner);
		expect(own.map((a) => a.achievement)).toEqual([NO_UNDO, WIN_1V1]);
		for (const viewer of [visitor, undefined]) {
			const seen = await earned(owner.userId, viewer);
			expect(seen.map((a) => a.achievement)).toEqual([WIN_1V1]);
		}
	});

	it("counts nothing from an observer upload", async () => {
		const owner = await makeUser({ discordUsername: "ach-observer" });
		await upload(
			owner,
			{
				uploaderIndex: null,
				achievements: [{ player: 0, achievement: WIN_1V1, turn: null }],
			},
			true,
		);
		expect(await earned(owner.userId, owner)).toEqual([]);
	});

	it("drives the profile's has_achievements flag off the same rule", async () => {
		const owner = await makeUser({ discordUsername: "ach-flag" });
		const visitor = await makeUser({ discordUsername: "ach-flag-visitor" });
		const flag = async (as?: TestUser): Promise<boolean> => {
			const body = await expectOk<{ has_achievements: boolean }>(
				await request.get({ path: `/v1/users/${owner.userId}`, as }),
			);
			return body.has_achievements;
		};
		expect(await flag(owner)).toBe(false);

		// The opponent's seat earned it, so the owner's tab stays hidden.
		await upload(
			owner,
			{ achievements: [{ player: 1, achievement: PLAY_FFA, turn: 5 }] },
			true,
		);
		expect(await flag(owner)).toBe(false);

		// A private game's achievement is a tab for its owner and for nobody
		// else: the flag applies the read's rule against the same viewer.
		await upload(
			owner,
			{ achievements: [{ player: 0, achievement: NO_UNDO, turn: 30 }] },
			false,
		);
		expect(await flag(owner)).toBe(true);
		expect(await flag(visitor)).toBe(false);
		expect(await flag()).toBe(false);

		await upload(
			owner,
			{ achievements: [{ player: 0, achievement: WIN_1V1, turn: null }] },
			true,
		);
		expect(await flag(visitor)).toBe(true);
		expect(await flag()).toBe(true);
	});

	it("answers 404 for an unknown user", async () => {
		const res = await request.get({
			path: "/v1/users/AAAAAAAAAAAAAAAAAAAAA/achievements",
		});
		expect(res.status).toBe(404);
	});
});
