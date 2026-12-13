// The blob's mercenary_events reaches the table migration 0067 adds on both
// writers, the upload and the admin reindex, and a blob without the field
// (parsed before 2.35.0) is still accepted and writes no rows.
//
// Rows from one `it` persist into the next (one storage per file), so each
// case reads only its own game's rows.

import { applyD1Migrations, env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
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
		`SELECT player_index, event, slot, turn, taken, unit_type, unit_class, units
		   FROM mercenary_events
		  WHERE game_id = ?
		  ORDER BY player_index, event, slot`,
	)
		.bind(gameId)
		.all();
	return rows.results ?? [];
}

describe("mercenary_events indexing", () => {
	it("writes every seat's rows on upload, and rebuilds them on reindex", async () => {
		const owner = await makeUser({ discordUsername: "merc-index" });
		const gameId = await upload(owner, {
			mercenaryEvents: [
				{
					player: 0,
					event: "EVENTSTORY_MERCENARY_CHARIOT",
					turn: 31,
					taken: true,
					unitType: "UNIT_CHARIOT",
					unitClass: null,
					units: 1,
				},
				// Both accept options of a two-option event: two rows, slots
				// 0 and 1, in the event's option order.
				{
					player: 0,
					event: "EVENTSTORY_RAID_MERCENARIES",
					turn: 44,
					taken: true,
					unitType: "UNIT_HORSE_ARCHER",
					unitClass: null,
					units: 1,
				},
				{
					player: 0,
					event: "EVENTSTORY_RAID_MERCENARIES",
					turn: 44,
					taken: true,
					unitType: "UNIT_HORSEMAN",
					unitClass: null,
					units: 1,
				},
				{
					player: 1,
					event: "EVENTSTORY_RELIGIOUS_MERCENARIES",
					turn: 60,
					taken: false,
					unitType: null,
					unitClass: "BONUSUNITCLASS_POLEARM_INFANTRY",
					units: 0,
				},
			],
		});
		const expected = [
			{
				player_index: 0,
				event: "EVENTSTORY_MERCENARY_CHARIOT",
				slot: 0,
				turn: 31,
				taken: 1,
				unit_type: "UNIT_CHARIOT",
				unit_class: null,
				units: 1,
			},
			{
				player_index: 0,
				event: "EVENTSTORY_RAID_MERCENARIES",
				slot: 0,
				turn: 44,
				taken: 1,
				unit_type: "UNIT_HORSE_ARCHER",
				unit_class: null,
				units: 1,
			},
			{
				player_index: 0,
				event: "EVENTSTORY_RAID_MERCENARIES",
				slot: 1,
				turn: 44,
				taken: 1,
				unit_type: "UNIT_HORSEMAN",
				unit_class: null,
				units: 1,
			},
			{
				player_index: 1,
				event: "EVENTSTORY_RELIGIOUS_MERCENARIES",
				slot: 0,
				turn: 60,
				taken: 0,
				unit_type: null,
				unit_class: "BONUSUNITCLASS_POLEARM_INFANTRY",
				units: 0,
			},
		];
		expect(await rowsOf(gameId)).toEqual(expected);

		// The reindex deletes the game's rows before it writes them, so a stale
		// row it does not rebuild is gone afterwards.
		await env.SHARE_DB.prepare(
			`UPDATE mercenary_events SET units = 99 WHERE game_id = ?`,
		)
			.bind(gameId)
			.run();
		await env.SHARE_DB.prepare(
			`INSERT INTO mercenary_events
			   (game_id, player_index, event, slot, turn, taken, unit_type, unit_class, units)
			 VALUES (?, 1, 'EVENTSTORY_MERCENARY_ARCHER', 0, 5, 0, 'UNIT_ARCHER', NULL, 0)`,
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

	it("accepts a blob parsed before 2.35.0 and writes no rows for it", async () => {
		const owner = await makeUser({ discordUsername: "merc-old-blob" });
		const gameId = await upload(owner, { parserVersion: "2.34.0" });
		expect(await rowsOf(gameId)).toEqual([]);
	});
});
