// The blob's units, unit_promotions and unit_effects are counted into the table
// migration 0073 adds on both the upload and the admin reindex.
//
// Rows from one `it` persist into the next (one storage per file), so each
// case reads only its own game's rows.

import { applyD1Migrations, env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { MAX_UNIT_PROMOTIONS } from "../../../src/schemas/game";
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
	const form = await buildUploadFormData({ winnerIndex: 0, ...opts });
	const { game_id } = await expectOk<{ game_id: string }>(
		await postMultipart({ path: "/v1/games", form, as }),
	);
	return game_id;
}

async function rowsOf(gameId: string) {
	const rows = await env.SHARE_DB.prepare(
		`SELECT player_index, unit_type, promotion, units
		   FROM promotion_picks
		  WHERE game_id = ?
		  ORDER BY player_index, unit_type, promotion`,
	)
		.bind(gameId)
		.all();
	return rows.results ?? [];
}

const eagleEye = {
	unitType: "UNIT_SLINGER",
	level: 2,
	promotions: ["PROMOTION_EAGLE_EYE"],
	dealt: ["PROMOTION_MARKSMAN", "PROMOTION_COMBAT1"],
};

describe("promotion_picks indexing", () => {
	it("counts first promotions on upload, and rebuilds them on reindex", async () => {
		const owner = await makeUser({ discordUsername: "promo-index" });
		const gameId = await upload(owner, {
			unitsOnMap: [
				{ player: 0, ...eagleEye },
				{ player: 0, ...eagleEye },
				{ player: 0, ...eagleEye, unitType: "UNIT_ARCHER" },
				{ player: 1, ...eagleEye },
			],
		});
		const row = (player_index: number, unit_type: string, units: number) => ({
			player_index,
			unit_type,
			promotion: "PROMOTION_EAGLE_EYE",
			units,
		});
		const expected = [
			row(0, "UNIT_ARCHER", 1),
			row(0, "UNIT_SLINGER", 2),
			row(1, "UNIT_SLINGER", 1),
		];
		expect(await rowsOf(gameId)).toEqual(expected);

		// The reindex deletes the game's rows before it writes them, so a stale
		// row it does not rebuild is gone afterwards.
		await env.SHARE_DB.prepare(
			`INSERT INTO promotion_picks
			   (game_id, player_index, unit_type, promotion, units)
			 VALUES (?, 1, 'UNIT_AXEMAN', 'PROMOTION_WARDEN', 1)`,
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

	it("skips units whose first pick is not known", async () => {
		const owner = await makeUser({ discordUsername: "promo-skip" });
		const gameId = await upload(owner, {
			unitsOnMap: [
				// A tribe's unit.
				{ player: null, ...eagleEye },
				// No level gained, so the city that trained it gave the promotion.
				{ player: 0, ...eagleEye, level: undefined },
				// Two promotions, and the save does not say which came first.
				{
					player: 0,
					...eagleEye,
					level: 3,
					promotions: ["PROMOTION_EAGLE_EYE", "PROMOTION_MARKSMAN"],
				},
				// A level the player has not used yet.
				{ player: 0, ...eagleEye, promotions: [] },
			],
		});
		expect(await rowsOf(gameId)).toEqual([]);
	});

	it("skips units given a first promotion's effect for free", async () => {
		const owner = await makeUser({ discordUsername: "promo-free" });
		const gameId = await upload(owner, {
			unitsOnMap: [
				{ player: 0, ...eagleEye, effects: ["EFFECTUNIT_FOCUS1"] },
				// Not the effect of a promotion a new unit can be dealt.
				{ player: 1, ...eagleEye, effects: ["EFFECTUNIT_FOCUS2"] },
			],
		});
		expect(await rowsOf(gameId)).toEqual([
			{
				player_index: 1,
				unit_type: "UNIT_SLINGER",
				promotion: "PROMOTION_EAGLE_EYE",
				units: 1,
			},
		]);
	});

	it("writes no rows when the blob does not record free effects", async () => {
		const owner = await makeUser({ discordUsername: "promo-old-parser" });
		const gameId = await upload(owner, {
			unitsOnMap: [{ player: 0, ...eagleEye }],
			omitUnitEffects: true,
		});
		expect(await rowsOf(gameId)).toEqual([]);
	});

	it("accepts a blob without the three arrays", async () => {
		const owner = await makeUser({ discordUsername: "promo-none" });
		expect(await rowsOf(await upload(owner, {}))).toEqual([]);
	});

	it("rejects a blob with more promotions than the limit", async () => {
		const owner = await makeUser({ discordUsername: "promo-too-many" });
		const form = await buildUploadFormData({
			winnerIndex: 0,
			unitsOnMap: [
				{
					player: 0,
					unitType: "UNIT_SLINGER",
					dealt: Array.from(
						{ length: MAX_UNIT_PROMOTIONS + 1 },
						() => "PROMOTION_COMBAT1",
					),
				},
			],
		});
		const res = await postMultipart({ path: "/v1/games", form, as: owner });
		expect(res.status).toBe(400);
	});
});
