// The blob's tech_choices is written to the table migration 0072 adds on both
// the upload and the admin reindex. A blob without the field (parsed before
// 2.16.0) is still accepted and writes no rows.
//
// Rows from one `it` persist into the next (one storage per file), so each
// case reads only its own game's rows.

import { applyD1Migrations, env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { MAX_TECH_CARDS } from "../../../src/schemas/game";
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

async function upload(
	as: TestUser,
	opts: Partial<UploadFixtureOpts>,
): Promise<string> {
	const form = await buildUploadFormData({
		winnerIndex: 0,
		parserVersion: "2.35.0",
		...opts,
	});
	const { game_id } = await expectOk<{ game_id: string }>(
		await postMultipart({ path: "/v1/games", form, as }),
	);
	return game_id;
}

async function rowsOf(gameId: string) {
	const rows = await env.SHARE_DB.prepare(
		`SELECT player_index, tech, drawn, taken
		   FROM tech_draws
		  WHERE game_id = ?
		  ORDER BY player_index, tech`,
	)
		.bind(gameId)
		.all();
	return rows.results ?? [];
}

describe("tech_draws indexing", () => {
	it("counts each seat's cards on upload, and rebuilds them on reindex", async () => {
		const owner = await makeUser({ discordUsername: "draws-index" });
		const gameId = await upload(owner, {
			techChoices: [
				{
					player: 0,
					tech: "TECH_TRAPPING",
					alternates: ["TECH_DRAMA", "TECH_DRAMA_BONUS_SETTLER"],
				},
				{ player: 0, tech: "TECH_POLIS", alternates: ["TECH_DRAMA"] },
				{ player: 0, tech: "TECH_DRAMA", alternates: [] },
				{ player: 1, tech: "TECH_DRAMA", alternates: ["TECH_POLIS"] },
			],
		});
		const expected = [
			{ player_index: 0, tech: "TECH_DRAMA", drawn: 3, taken: 1 },
			{ player_index: 0, tech: "TECH_DRAMA_BONUS_SETTLER", drawn: 1, taken: 0 },
			{ player_index: 0, tech: "TECH_POLIS", drawn: 1, taken: 1 },
			{ player_index: 0, tech: "TECH_TRAPPING", drawn: 1, taken: 1 },
			{ player_index: 1, tech: "TECH_DRAMA", drawn: 1, taken: 1 },
			{ player_index: 1, tech: "TECH_POLIS", drawn: 1, taken: 0 },
		];
		expect(await rowsOf(gameId)).toEqual(expected);

		// The reindex deletes the game's rows before it writes them, so a stale
		// row it does not rebuild is gone afterwards.
		await env.SHARE_DB.prepare(
			`UPDATE tech_draws SET drawn = 99 WHERE game_id = ?`,
		)
			.bind(gameId)
			.run();
		await env.SHARE_DB.prepare(
			`INSERT INTO tech_draws (game_id, player_index, tech, drawn, taken)
			 VALUES (?, 1, 'TECH_COINAGE', 1, 0)`,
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

	it("accepts a blob parsed before 2.16.0 and writes no rows for it", async () => {
		const owner = await makeUser({ discordUsername: "draws-old-blob" });
		const gameId = await upload(owner, { parserVersion: "2.15.0" });
		expect(await rowsOf(gameId)).toEqual([]);
	});

	it("rejects a blob with more tech cards than the limit", async () => {
		const owner = await makeUser({ discordUsername: "draws-too-many" });
		const form = await buildUploadFormData({
			winnerIndex: 0,
			parserVersion: "2.35.0",
			techChoices: [
				{
					player: 0,
					tech: "TECH_POLIS",
					alternates: Array.from(
						{ length: MAX_TECH_CARDS },
						(_, i) => `TECH_${i}`,
					),
				},
			],
		});
		const res = await postMultipart({ path: "/v1/games", form, as: owner });
		expect(res.status).toBe(400);
	});
});
