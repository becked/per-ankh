// Behavior tests for POST /v1/tournaments/:id/matches/:match_id/map/redraw.
//
// The redraw runs the round-generation map engine over the pool minus the
// match's current script, with the history round generation would have seen.

import { applyD1Migrations, env } from "cloudflare:test";
import { nanoid } from "nanoid";
import { beforeAll, describe, expect, it } from "vitest";
import { expectErrorCode, expectOk } from "../../helpers/assertions";
import { makeTournament, type TestTournament } from "../../helpers/builders";
import { request } from "../../helpers/requests";

beforeAll(async () => {
	await applyD1Migrations(env.SHARE_DB, env.TEST_MIGRATIONS);
});

const FIVE_MAPS = [
	"MAP_SEASIDE",
	"MAP_RIVER",
	"MAP_CONTINENTS",
	"MAP_DONUT",
	"MAP_PLATEAU",
];

type MatchResult = { match: { map_pool_id: string; map_script: string } };

function redraw(t: TestTournament, matchId: string) {
	return request.post({
		path: `/v1/tournaments/${t.tournamentId}/matches/${matchId}/map/redraw`,
		as: t.admin,
	});
}

describe("POST /v1/tournaments/:id/matches/:match_id/map/redraw", () => {
	it("changes the script and avoids scripts either player has played", async () => {
		const t = await makeTournament({
			advanceTo: "swiss-round-1-complete",
			allowedMaps: FIVE_MAPS,
		});
		const all = await t.matches();
		const target = all.find((m) => m.status === "pending");
		expect(target).toBeDefined();
		if (!target) return;
		const played = new Set(
			all
				.filter(
					(m) =>
						m.status === "complete" &&
						[m.slot_a_id, m.slot_b_id].some((s) =>
							[target.slot_a_id, target.slot_b_id].includes(s as string),
						),
				)
				.map((m) => m.map_script),
		);
		expect(played.size).toBeGreaterThan(0);

		let previous = target.map_script;
		for (let i = 0; i < 12; i++) {
			const body = await expectOk<MatchResult>(
				await redraw(t, target.match_id),
			);
			expect(body.match.map_script).not.toBe(previous);
			expect(played.has(body.match.map_script)).toBe(false);
			previous = body.match.map_script;
		}
		const stored = (await t.matches()).find(
			(m) => m.match_id === target.match_id,
		);
		expect(stored?.map_script).toBe(previous);
		expect(FIVE_MAPS).toContain(stored?.map_script);
		expect(stored?.map_pool_id).toBe(`map-${FIVE_MAPS.indexOf(previous!)}`);
	});

	it("refuses a decided match", async () => {
		const t = await makeTournament({ advanceTo: "swiss-round-1-complete" });
		const decided = (await t.matches()).find((m) => m.status === "complete");
		expect(decided).toBeDefined();
		if (!decided) return;
		await expectErrorCode(await redraw(t, decided.match_id), {
			status: 409,
			code: "MATCH_NOT_PENDING",
		});
	});

	it("refuses a bye", async () => {
		const t = await makeTournament({
			advanceTo: "swiss-round-1-generated",
			slotsPerDivision: 3,
		});
		const bye = (await t.matches()).find((m) => m.status === "bye");
		expect(bye).toBeDefined();
		if (!bye) return;
		await expectErrorCode(await redraw(t, bye.match_id), {
			status: 409,
			code: "MATCH_IS_BYE",
		});
	});

	it("refuses when the pool has no script other than the current one", async () => {
		const t = await makeTournament({
			advanceTo: "swiss-round-1-generated",
			allowedMaps: ["MAP_SEASIDE"],
		});
		const m = (await t.matches()).find((row) => row.status === "pending");
		expect(m).toBeDefined();
		if (!m) return;
		await expectErrorCode(await redraw(t, m.match_id), {
			status: 409,
			code: "NO_ALTERNATIVE_MAP",
		});
	});

	it("404s for a match in another tournament", async () => {
		const a = await makeTournament({ advanceTo: "swiss-round-1-generated" });
		const b = await makeTournament({
			advanceTo: "swiss-round-1-generated",
			admin: a.admin,
		});
		const bMatch = (await b.matches()).find((m) => m.status === "pending");
		expect(bMatch).toBeDefined();
		if (!bMatch) return;
		await expectErrorCode(await redraw(a, bMatch.match_id), {
			status: 404,
			code: "MATCH_NOT_FOUND",
		});
	});

	it("401s without a session", async () => {
		const t = await makeTournament({ advanceTo: "swiss-round-1-generated" });
		const m = (await t.matches()).find((row) => row.status === "pending");
		const res = await request.post({
			path: `/v1/tournaments/${t.tournamentId}/matches/${m!.match_id}/map/redraw`,
		});
		expect(res.status).toBe(401);
	});

	it("counts a championship match's Swiss maps as played by its seats", async () => {
		const t = await makeTournament({
			advanceTo: "swiss-round-1-complete",
			allowedMaps: FIVE_MAPS,
		});
		const all = await t.matches();
		const r1 = all.find((m) => m.status === "complete" && m.slot_b_id);
		expect(r1).toBeDefined();
		if (!r1) return;
		const swissA = r1.slot_a_id;
		const swissB = r1.slot_b_id!;
		const played = new Set(
			all
				.filter((m) =>
					[swissA, swissB].some((s) => s === m.slot_a_id || s === m.slot_b_id),
				)
				.map((m) => m.map_script),
		);

		// A bracket seat is a fresh slot row linked to its Swiss seat; build a
		// minimal championship round with one pending match between two seats.
		const chA = nanoid(21);
		const chB = nanoid(21);
		for (const [id, source, seed] of [
			[chA, swissA, 1],
			[chB, swissB, 2],
		] as const) {
			await env.SHARE_DB.prepare(
				`INSERT INTO tournament_slots
				   (slot_id, tournament_id, phase, division, championship_seed,
				    discord_username, source_slot_id)
				 VALUES (?, ?, 'championship', NULL, ?, ?, ?)`,
			)
				.bind(id, t.tournamentId, seed, `champ-${id}`, source)
				.run();
		}
		const roundId = nanoid(21);
		await env.SHARE_DB.prepare(
			`INSERT INTO tournament_rounds
			   (round_id, tournament_id, phase, division, round_number, status)
			 VALUES (?, ?, 'championship', NULL, 1, 'in_progress')`,
		)
			.bind(roundId, t.tournamentId)
			.run();
		const unplayed = FIVE_MAPS.findIndex((s) => !played.has(s));
		const matchId = nanoid(21);
		await env.SHARE_DB.prepare(
			`INSERT INTO tournament_matches
			   (match_id, round_id, slot_a_id, slot_b_id, map_pool_id, map_script,
			    status, match_index)
			 VALUES (?, ?, ?, ?, ?, ?, 'pending', 1)`,
		)
			.bind(matchId, roundId, chA, chB, `map-${unplayed}`, FIVE_MAPS[unplayed])
			.run();

		for (let i = 0; i < 12; i++) {
			const body = await expectOk<MatchResult>(await redraw(t, matchId));
			expect(played.has(body.match.map_script)).toBe(false);
		}
	});
});
