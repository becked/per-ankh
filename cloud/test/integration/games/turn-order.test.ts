// The turn-order columns migration 0061 adds, written by both writers: the
// upload (buildGameRow + buildSummaryStatements) and the admin reindex, which
// is the backfill for every game stored before the columns existed.
//
// The rule itself is derive-turn-order.test.ts's. These cases pin that it
// reaches D1 on each path, under the two shapes that differ — a team game
// that moves by team, and one whose style splits it seat by seat — and that
// the stats bundle reads the columns back by composition and position.

import { applyD1Migrations, env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { buildChartBundle } from "../../../src/stats/aggregate";
import { expectOk } from "../../helpers/assertions";
import { makeSiteAdmin, makeUser, type TestUser } from "../../helpers/builders";
import { postMultipart, request } from "../../helpers/requests";
import { buildUploadFormData } from "../../helpers/save-blob";

// One site admin for the file: the Worker recognizes exactly one.
let admin: TestUser;

beforeAll(async () => {
	await applyD1Migrations(env.SHARE_DB, env.TEST_MIGRATIONS);
	admin = await makeSiteAdmin();
});

// A 2v2: seats 0 and 2 on team 0, seats 1 and 3 on team 1, so a team's rank
// and its seats' ranks disagree.
const TEAMS_2V2 = [0, 1, 0, 1];

async function upload(
	as: TestUser,
	setupParameters: Record<string, string>,
	teams?: readonly number[],
): Promise<string> {
	const form = await buildUploadFormData({
		winnerIndex: 0,
		humans: teams?.length ?? 2,
		parserVersion: "2.31.0",
		setupParameters,
		...(teams ? { teams } : {}),
	});
	const { game_id } = await expectOk<{ game_id: string }>(
		await postMultipart({ path: "/v1/games", form, as }),
	);
	return game_id;
}

async function gameColumns(gameId: string) {
	return env.SHARE_DB.prepare(
		"SELECT turn_style, simultaneous_turns FROM games WHERE game_id = ?",
	)
		.bind(gameId)
		.first<{ turn_style: string | null; simultaneous_turns: number | null }>();
}

// [position, count] per seat, in seat order.
async function seatPositions(
	gameId: string,
): Promise<Array<[unknown, unknown]>> {
	const rows = await env.SHARE_DB.prepare(
		`SELECT turn_position, turn_position_count FROM player_summaries
		 WHERE game_id = ? ORDER BY player_index`,
	)
		.bind(gameId)
		.all<{
			turn_position: number | null;
			turn_position_count: number | null;
		}>();
	return (rows.results ?? []).map((r) => [
		r.turn_position,
		r.turn_position_count,
	]);
}

describe("turn order on upload", () => {
	it("ranks a team game's teams under a style that moves by team", async () => {
		const owner = await makeUser({ discordUsername: "turn-order-teams" });
		const gameId = await upload(
			owner,
			{ TurnStyle: "TURNSTYLE_TEAMS", SimultaneousTurns: "10" },
			TEAMS_2V2,
		);

		expect(await gameColumns(gameId)).toEqual({
			turn_style: "TURNSTYLE_TEAMS",
			simultaneous_turns: 10,
		});
		expect(await seatPositions(gameId)).toEqual([
			[1, 2],
			[2, 2],
			[1, 2],
			[2, 2],
		]);
	});

	it("ranks a team game's seats under TURNSTYLE_STRICT", async () => {
		const owner = await makeUser({ discordUsername: "turn-order-strict" });
		const gameId = await upload(
			owner,
			{ TurnStyle: "TURNSTYLE_STRICT" },
			TEAMS_2V2,
		);

		expect(await gameColumns(gameId)).toEqual({
			turn_style: "TURNSTYLE_STRICT",
			simultaneous_turns: 0,
		});
		expect(await seatPositions(gameId)).toEqual([
			[1, 4],
			[2, 4],
			[3, 4],
			[4, 4],
		]);
	});

	it("gives no seat a position under the simultaneous style", async () => {
		const owner = await makeUser({ discordUsername: "turn-order-simul" });
		const gameId = await upload(owner, {
			TurnStyle: "TURNSTYLE_SIMULTANEOUS",
		});

		expect(await seatPositions(gameId)).toEqual([
			[null, null],
			[null, null],
		]);
	});
});

describe("turn order on reindex", () => {
	it("rebuilds all four columns from the blob", async () => {
		const owner = await makeUser({ discordUsername: "turn-order-reindex" });
		const gameId = await upload(
			owner,
			{ TurnStyle: "TURNSTYLE_TEAMS", SimultaneousTurns: "5" },
			TEAMS_2V2,
		);

		// A game stored before migration 0061: every column NULL.
		await env.SHARE_DB.batch([
			env.SHARE_DB.prepare(
				"UPDATE games SET turn_style = NULL, simultaneous_turns = NULL WHERE game_id = ?",
			).bind(gameId),
			env.SHARE_DB.prepare(
				`UPDATE player_summaries SET turn_position = NULL,
				 turn_position_count = NULL WHERE game_id = ?`,
			).bind(gameId),
		]);

		await expectOk(
			await request.post({
				path: `/v1/admin/games/${gameId}/reindex`,
				as: admin,
			}),
		);

		expect(await gameColumns(gameId)).toEqual({
			turn_style: "TURNSTYLE_TEAMS",
			simultaneous_turns: 5,
		});
		expect(await seatPositions(gameId)).toEqual([
			[1, 2],
			[2, 2],
			[1, 2],
			[2, 2],
		]);
	});
});

describe("turn order in the stats bundle", () => {
	it("tallies a duel and an FFA apart, with the FFA's middle seat between", async () => {
		const owner = await makeUser({ discordUsername: "turn-order-bundle" });
		// Seat 0 wins both. The duel carries no team data, which a two-seat
		// game does not need; the FFA's three seats are three teams, so it is
		// not a team game and its seats move in index order.
		const duel = await upload(owner, { TurnStyle: "TURNSTYLE_STRICT" });
		const ffa = await upload(
			owner,
			{ TurnStyle: "TURNSTYLE_STRICT" },
			[0, 1, 2],
		);

		const { bundle } = await buildChartBundle(
			env,
			{ gameIds: [duel, ffa] },
			"2.31.0",
			"humans",
		);
		const cells = bundle.turnOrder
			.map((c) => [c.composition, c.position, c.games, c.wins])
			.sort((a, b) => String(a).localeCompare(String(b)));
		expect(cells).toEqual([
			["duel", "first", 1, 1],
			["duel", "last", 1, 0],
			["ffa", "between", 1, 0],
			["ffa", "first", 1, 1],
			["ffa", "last", 1, 0],
		]);
	});
});
