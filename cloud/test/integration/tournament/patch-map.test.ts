// Behavior tests for PATCH /v1/tournaments/:id/matches/:match_id/map.
//
// The endpoint is a narrow map-only edit. Slot identity is deliberately
// not patchable here — the substitute-username flow (patchSlot) covers
// player changes at the slot level. See PatchMatchMapSchema for rationale.

import { applyD1Migrations, env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { expectErrorCode, expectOk } from "../../helpers/assertions";
import {
	firstPendingMatchOf,
	makeTournament,
	makeUser,
} from "../../helpers/builders";
import { request } from "../../helpers/requests";
import { writeMatchMap } from "../../../src/tournament/admin";

beforeAll(async () => {
	await applyD1Migrations(env.SHARE_DB, env.TEST_MIGRATIONS);
});

describe("PATCH /v1/tournaments/:id/matches/:match_id/map", () => {
	describe("happy path", () => {
		it("changes the map to another pool instance on a pending match", async () => {
			const t = await makeTournament({
				advanceTo: "swiss-round-1-generated",
				allowedMaps: ["MAP_SEASIDE", "MAP_RIVER", "MAP_CONTINENTS"],
			});
			const m = await firstPendingMatchOf(t);

			// Builder assigns ids map-0/1/2 to the maps in order; map-2 is
			// MAP_CONTINENTS. The handler denormalizes its script onto the match.
			const res = await request.patch({
				path: `/v1/tournaments/${t.tournamentId}/matches/${m.match_id}/map`,
				as: t.admin,
				body: { map_pool_id: "map-2" },
			});

			const body = await expectOk<{
				match: { map_pool_id: string; map_script: string };
			}>(res);
			expect(body.match.map_pool_id).toBe("map-2");
			expect(body.match.map_script).toBe("MAP_CONTINENTS");
		});

		it("returns the current match unchanged when map_pool_id is omitted", async () => {
			const t = await makeTournament({ advanceTo: "swiss-round-1-generated" });
			const m = await firstPendingMatchOf(t);

			const res = await request.patch({
				path: `/v1/tournaments/${t.tournamentId}/matches/${m.match_id}/map`,
				as: t.admin,
				body: {},
			});

			const body = await expectOk<{ match: { map_script: string | null } }>(
				res,
			);
			expect(body.match.map_script).toBe(m.map_script);
		});
	});

	describe("cross-tournament authz", () => {
		it("rejects a patch when the match belongs to a different tournament", async () => {
			const a = await makeTournament({ advanceTo: "swiss-round-1-generated" });
			const b = await makeTournament({
				advanceTo: "swiss-round-1-generated",
				admin: a.admin,
			});
			const bMatch = await firstPendingMatchOf(b);

			const res = await request.patch({
				path: `/v1/tournaments/${a.tournamentId}/matches/${bMatch.match_id}/map`,
				as: a.admin,
				body: { map_pool_id: "map-1" },
			});

			await expectErrorCode(res, { status: 404, code: "MATCH_NOT_FOUND" });
		});

		it("rejects a patch for a non-existent match", async () => {
			const t = await makeTournament();
			const res = await request.patch({
				path: `/v1/tournaments/${t.tournamentId}/matches/aaaaaaaaaaaaaaaaaaaaa/map`,
				as: t.admin,
				body: { map_pool_id: "map-0" },
			});
			await expectErrorCode(res, { status: 404, code: "MATCH_NOT_FOUND" });
		});

		it("rejects a patch on a match whose status is already 'complete'", async () => {
			const t = await makeTournament({ advanceTo: "swiss-round-1-complete" });
			const reported = (await t.matches()).find((m) => m.status === "complete");
			expect(reported).toBeDefined();
			if (!reported) return;

			const res = await request.patch({
				path: `/v1/tournaments/${t.tournamentId}/matches/${reported.match_id}/map`,
				as: t.admin,
				body: { map_pool_id: "map-1" },
			});

			await expectErrorCode(res, { status: 409, code: "MATCH_NOT_PENDING" });
		});
	});

	describe("authentication & authorization regression", () => {
		it("returns 401 to an unauthenticated request", async () => {
			const t = await makeTournament({ advanceTo: "swiss-round-1-generated" });
			const m = await firstPendingMatchOf(t);

			const res = await request.patch({
				path: `/v1/tournaments/${t.tournamentId}/matches/${m.match_id}/map`,
				body: { map_pool_id: "map-1" },
			});

			await expectErrorCode(res, {
				status: 401,
				code: "UNAUTHORIZED",
			});
		});

		it("returns 403 to an admin of a different tournament", async () => {
			const t = await makeTournament({ advanceTo: "swiss-round-1-generated" });
			const otherAdmin = await makeUser();
			// Give otherAdmin admin rights on a different tournament so they
			// have a session, but not on `t`.
			await makeTournament({ admin: otherAdmin });
			const m = await firstPendingMatchOf(t);

			const res = await request.patch({
				path: `/v1/tournaments/${t.tournamentId}/matches/${m.match_id}/map`,
				as: otherAdmin,
				body: { map_pool_id: "map-1" },
			});

			await expectErrorCode(res, { status: 403, code: "NOT_TOURNAMENT_ADMIN" });
		});
	});

	// The handlers' own status checks refuse a decided match before the write,
	// so these call the write directly to pin its guard: the status a report
	// can move the match to between the read and the write.
	describe("the guarded write (writeMatchMap)", () => {
		const continents = {
			id: "map-2",
			script: "MAP_CONTINENTS",
			options: {},
		};

		it("refuses a match reported after the read and leaves its map", async () => {
			const t = await makeTournament({ advanceTo: "swiss-round-1-complete" });
			const reported = (await t.matches()).find((m) => m.status === "complete");
			expect(reported).toBeDefined();
			if (!reported) return;

			expect(
				await writeMatchMap(env, reported.match_id, continents, [
					"pending",
					"bye",
				]),
			).toBe(false);
			const stored = (await t.matches()).find(
				(m) => m.match_id === reported.match_id,
			);
			expect(stored?.map_pool_id).toBe(reported.map_pool_id);
			expect(stored?.map_script).toBe(reported.map_script);
		});

		it("writes a bye only when the caller allows one", async () => {
			const t = await makeTournament({
				advanceTo: "swiss-round-1-generated",
				slotsPerDivision: 3,
			});
			const bye = (await t.matches()).find((m) => m.status === "bye");
			expect(bye).toBeDefined();
			if (!bye) return;

			expect(
				await writeMatchMap(env, bye.match_id, continents, ["pending"]),
			).toBe(false);
			expect(
				await writeMatchMap(env, bye.match_id, continents, ["pending", "bye"]),
			).toBe(true);
		});

		it("counts rewriting a pending match's current map as a write", async () => {
			const t = await makeTournament({
				advanceTo: "swiss-round-1-generated",
				allowedMaps: ["MAP_SEASIDE", "MAP_RIVER", "MAP_CONTINENTS"],
			});
			const m = await firstPendingMatchOf(t);
			if (m.map_pool_id === null || m.map_script === null) {
				throw new Error("expected the fixture match to have a map");
			}

			expect(
				await writeMatchMap(
					env,
					m.match_id,
					{ id: m.map_pool_id, script: m.map_script, options: {} },
					["pending", "bye"],
				),
			).toBe(true);
		});
	});
});
