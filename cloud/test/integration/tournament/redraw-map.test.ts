// Behavior tests for POST /v1/tournaments/:id/matches/:match_id/map/redraw.
//
// The redraw runs the round-generation map engine over the pool minus the
// match's current script. Its history is every other match in the tournament,
// re-keyed with withSwissMapHistory for a championship match.

import { applyD1Migrations, env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { expectErrorCode, expectOk } from "../../helpers/assertions";
import {
	firstPendingMatchOf,
	makeTournament,
	makeUser,
	type TestTournament,
} from "../../helpers/builders";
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
		const target = await firstPendingMatchOf(t);
		const all = await t.matches();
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
			code: "MATCH_NOT_PENDING",
		});
	});

	it("refuses when the pool has no script other than the current one", async () => {
		const t = await makeTournament({
			advanceTo: "swiss-round-1-generated",
			allowedMaps: ["MAP_SEASIDE"],
		});
		const m = await firstPendingMatchOf(t);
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
		const bMatch = await firstPendingMatchOf(b);
		await expectErrorCode(await redraw(a, bMatch.match_id), {
			status: 404,
			code: "MATCH_NOT_FOUND",
		});
	});

	it("401s without a session", async () => {
		const t = await makeTournament({ advanceTo: "swiss-round-1-generated" });
		const m = await firstPendingMatchOf(t);
		const res = await request.post({
			path: `/v1/tournaments/${t.tournamentId}/matches/${m.match_id}/map/redraw`,
		});
		await expectErrorCode(res, { status: 401, code: "UNAUTHORIZED" });
	});

	it("403s for an admin of a different tournament", async () => {
		const t = await makeTournament({ advanceTo: "swiss-round-1-generated" });
		const otherAdmin = await makeUser();
		await makeTournament({ admin: otherAdmin });
		const m = await firstPendingMatchOf(t);
		const res = await request.post({
			path: `/v1/tournaments/${t.tournamentId}/matches/${m.match_id}/map/redraw`,
			as: otherAdmin,
		});
		await expectErrorCode(res, { status: 403, code: "NOT_TOURNAMENT_ADMIN" });
	});

	it("counts a championship match's Swiss maps as played by its seats", async () => {
		// The flow test's shape, through the real transition so each championship
		// seat is linked to its Swiss seat the way the app links it. Swiss draws
		// from a one-map pool, so every seat plays MAP_SEASIDE. The pool then
		// grows to three and the semifinals take MAP_RIVER and MAP_DESERT. A
		// semifinal redraw can pick MAP_SEASIDE or the other semifinal's map:
		// counting the seats' Swiss maps rules out MAP_SEASIDE, and without that
		// count the spread-across-the-round preference would pick it.
		const t = await makeTournament({
			slotsPerDivision: 4,
			allowedMaps: ["MAP_SEASIDE"],
		});
		await expectOk(
			await request.patch({
				path: `/v1/tournaments/${t.tournamentId}`,
				as: t.admin,
				body: {
					swiss_wins_to_advance: 1,
					swiss_losses_to_eliminate: 1,
					swiss_max_rounds: 1,
				},
			}),
		);
		await expectOk(
			await request.post({
				path: `/v1/tournaments/${t.tournamentId}/start`,
				as: t.admin,
			}),
		);
		for (const m of await t.matches()) {
			if (m.status === "bye") continue;
			await expectOk(
				await request.patch({
					path: `/v1/tournaments/${t.tournamentId}/matches/${m.match_id}`,
					as: t.admin,
					body: { winner_slot_id: m.slot_a_id, status: "complete" },
				}),
			);
		}
		// Grow the pool before the bracket, keeping the builder's id scheme. The
		// API's map_pool schema takes only real MAPCLASS_* scripts, so this goes
		// in by SQL as in the flow test.
		await env.SHARE_DB.prepare(
			"UPDATE tournaments SET map_pool = ? WHERE tournament_id = ?",
		)
			.bind(
				JSON.stringify(
					["MAP_SEASIDE", "MAP_RIVER", "MAP_DESERT"].map((script, i) => ({
						id: `map-${i}`,
						script,
						options: {},
					})),
				),
				t.tournamentId,
			)
			.run();
		await expectOk(
			await request.post({
				path: `/v1/tournaments/${t.tournamentId}/transition-championship`,
				as: t.admin,
			}),
		);

		const champR1 = (await t.rounds()).find(
			(r) => r.phase === "championship" && r.round_number === 1,
		);
		expect(champR1).toBeDefined();
		if (!champR1) return;
		const semis = (await t.matches()).filter(
			(m) => m.round_id === champR1.round_id,
		);
		expect(new Set(semis.map((m) => m.map_script))).toEqual(
			new Set(["MAP_RIVER", "MAP_DESERT"]),
		);
		const [target, other] = semis;

		// The first draw has one script neither seat has played: the other
		// semifinal's. Later draws alternate between MAP_RIVER and MAP_DESERT.
		const first = await expectOk<MatchResult>(await redraw(t, target.match_id));
		expect(first.match.map_script).toBe(other.map_script);
		for (let i = 0; i < 4; i++) {
			const body = await expectOk<MatchResult>(
				await redraw(t, target.match_id),
			);
			expect(body.match.map_script).not.toBe("MAP_SEASIDE");
		}
	});
});
