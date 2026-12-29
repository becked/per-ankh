// The blob's units reach the table migration 0071 adds on both writers, the
// upload and the admin reindex, counted per seat and unit type.

import { applyD1Migrations, env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { expectOk } from "../../helpers/assertions";
import { makeSiteAdmin, makeUser } from "../../helpers/builders";
import { postMultipart, request } from "../../helpers/requests";
import { buildUploadFormData } from "../../helpers/save-blob";

beforeAll(async () => {
	await applyD1Migrations(env.SHARE_DB, env.TEST_MIGRATIONS);
});

async function rowsOf(gameId: string) {
	const rows = await env.SHARE_DB.prepare(
		`SELECT player_index, unit_type, count
		   FROM player_units_at_end
		  WHERE game_id = ?
		  ORDER BY player_index, unit_type`,
	)
		.bind(gameId)
		.all();
	return rows.results;
}

describe("player_units_at_end indexing", () => {
	it("counts each seat's units on upload, and rebuilds them on reindex", async () => {
		const owner = await makeUser({ discordUsername: "units-at-end" });
		const admin = await makeSiteAdmin();
		const form = await buildUploadFormData({
			winnerIndex: 0,
			unitsOnMap: [
				{ player: 0, unitType: "UNIT_MILITIA" },
				{ player: 1, unitType: "UNIT_MILITIA" },
				{ player: 0, unitType: "UNIT_MILITIA" },
				{ player: 0, unitType: "UNIT_WORKER" },
				// A tribe's unit has no owning player and gets no row.
				{ player: null, unitType: "UNIT_WARRIOR" },
			],
		});
		const { game_id: gameId } = await expectOk<{ game_id: string }>(
			await postMultipart({ path: "/v1/games", form, as: owner }),
		);
		const expected = [
			{ player_index: 0, unit_type: "UNIT_MILITIA", count: 2 },
			{ player_index: 0, unit_type: "UNIT_WORKER", count: 1 },
			{ player_index: 1, unit_type: "UNIT_MILITIA", count: 1 },
		];
		expect(await rowsOf(gameId)).toEqual(expected);

		// A stale row the reindex does not rebuild is gone afterwards.
		await env.SHARE_DB.prepare(
			`INSERT INTO player_units_at_end
			   (game_id, player_index, unit_type, count)
			 VALUES (?, 1, 'UNIT_ARCHER', 9)`,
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
});
