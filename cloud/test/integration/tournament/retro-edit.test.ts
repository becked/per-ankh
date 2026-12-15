// Behavior tests for PATCH /v1/tournaments/:id/matches/:match_id (retro-edit).
//
// Covers:
//   #8   winner_slot_id must be one of {match.slot_a_id, match.slot_b_id};
//        defense-in-depth via loadSlotInTournament.
//   regression: downstream-block, cross-tournament 404, status transitions.
//   #488 a championship edit and the match it feeds: deleted while pending,
//        refused once reported, never blocked by later rounds alone.
//   #506 a match after round 1 lists the better seed first. The edited
//        match's winner can then sit in either seat of the match it feeds.

import { applyD1Migrations, env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { expectErrorCode, expectOk } from "../../helpers/assertions";
import {
	championshipMatchAt,
	firstPendingMatchOf,
	makeChampionshipAtSemifinal1,
	makeTournament,
	makeUser,
	reportMatch,
	type TestTournament,
} from "../../helpers/builders";
import { request } from "../../helpers/requests";
import type { MatchRow } from "../../../src/tournament/data";

beforeAll(async () => {
	await applyD1Migrations(env.SHARE_DB, env.TEST_MIGRATIONS);
});

describe("PATCH /v1/tournaments/:id/matches/:match_id (retro-edit)", () => {
	describe("happy path", () => {
		it("reports a winner that matches slot_a_id", async () => {
			const t = await makeTournament({
				advanceTo: "swiss-round-1-generated",
			});
			const m = await firstPendingMatchOf(t);

			const res = await request.patch({
				path: `/v1/tournaments/${t.tournamentId}/matches/${m.match_id}`,
				as: t.admin,
				body: { winner_slot_id: m.slot_a_id, status: "complete" },
			});

			const body = await expectOk<{
				match: { winner_slot_id: string | null; status: string };
			}>(res);
			expect(body.match.winner_slot_id).toBe(m.slot_a_id);
			expect(body.match.status).toBe("complete");
		});

		it("reports a winner that matches slot_b_id", async () => {
			const t = await makeTournament({
				advanceTo: "swiss-round-1-generated",
			});
			const m = await firstPendingMatchOf(t);
			expect(m.slot_b_id).not.toBeNull();
			if (!m.slot_b_id) return;

			const res = await request.patch({
				path: `/v1/tournaments/${t.tournamentId}/matches/${m.match_id}`,
				as: t.admin,
				body: { winner_slot_id: m.slot_b_id, status: "complete" },
			});

			const body = await expectOk<{ match: { winner_slot_id: string | null } }>(
				res,
			);
			expect(body.match.winner_slot_id).toBe(m.slot_b_id);
		});

		it("clears a previously-set winner by sending winner_slot_id=null", async () => {
			const t = await makeTournament({
				advanceTo: "swiss-round-1-complete",
			});
			const reported = (await t.matches()).find(
				(row) => row.status === "complete",
			);
			expect(reported).toBeDefined();
			if (!reported) return;

			const res = await request.patch({
				path: `/v1/tournaments/${t.tournamentId}/matches/${reported.match_id}`,
				as: t.admin,
				body: { winner_slot_id: null, status: "pending" },
			});

			const body = await expectOk<{
				match: { winner_slot_id: string | null; status: string };
			}>(res);
			expect(body.match.winner_slot_id).toBeNull();
			expect(body.match.status).toBe("pending");
		});
	});

	describe("winner-in-match validation (#8)", () => {
		it("rejects a winner_slot_id outside the match's two slots", async () => {
			const t = await makeTournament({
				advanceTo: "swiss-round-1-generated",
			});
			const m = await firstPendingMatchOf(t);
			const inMatch = new Set([m.slot_a_id, m.slot_b_id]);
			const stranger = t.slotsByDivision.A.find((s) => !inMatch.has(s.slotId));
			expect(stranger).toBeDefined();
			if (!stranger) return;

			const res = await request.patch({
				path: `/v1/tournaments/${t.tournamentId}/matches/${m.match_id}`,
				as: t.admin,
				body: { winner_slot_id: stranger.slotId, status: "complete" },
			});

			await expectErrorCode(res, {
				status: 400,
				code: "WINNER_NOT_IN_MATCH",
			});
		});

		it("rejects a winner_slot_id from a different tournament", async () => {
			const a = await makeTournament({
				advanceTo: "swiss-round-1-generated",
			});
			const b = await makeTournament({ admin: a.admin });
			const m = await firstPendingMatchOf(a);
			const foreignSlot = b.slotsByDivision.A[0];

			const res = await request.patch({
				path: `/v1/tournaments/${a.tournamentId}/matches/${m.match_id}`,
				as: a.admin,
				body: { winner_slot_id: foreignSlot.slotId, status: "complete" },
			});

			// Caught by the membership check before defense-in-depth runs.
			await expectErrorCode(res, {
				status: 400,
				code: "WINNER_NOT_IN_MATCH",
			});
		});
	});

	describe("status ↔ winner_slot_id coupling (#14)", () => {
		it("rejects status='pending' with an explicit non-null winner_slot_id", async () => {
			const t = await makeTournament({
				advanceTo: "swiss-round-1-generated",
			});
			const m = await firstPendingMatchOf(t);

			const res = await request.patch({
				path: `/v1/tournaments/${t.tournamentId}/matches/${m.match_id}`,
				as: t.admin,
				body: { winner_slot_id: m.slot_a_id, status: "pending" },
			});

			await expectErrorCode(res, {
				status: 400,
				code: "WINNER_REQUIRES_NON_PENDING_STATUS",
			});
		});

		it("forces winner_slot_id to null when patching status to 'pending' without an explicit winner", async () => {
			// Start with a reported match; admin sends only { status: 'pending' }.
			// The server-side invariant should clear winner_slot_id automatically
			// rather than leave the row in a status=pending + winner_set state.
			const t = await makeTournament({
				advanceTo: "swiss-round-1-complete",
			});
			const reported = (await t.matches()).find(
				(row) => row.status === "complete",
			);
			expect(reported).toBeDefined();
			if (!reported) return;
			expect(reported.winner_slot_id).not.toBeNull();

			const res = await request.patch({
				path: `/v1/tournaments/${t.tournamentId}/matches/${reported.match_id}`,
				as: t.admin,
				body: { status: "pending" },
			});

			const body = await expectOk<{
				match: { winner_slot_id: string | null; status: string };
			}>(res);
			expect(body.match.status).toBe("pending");
			expect(body.match.winner_slot_id).toBeNull();
		});

		it("rejects status='complete' with an explicit null winner_slot_id", async () => {
			const t = await makeTournament({
				advanceTo: "swiss-round-1-generated",
			});
			const m = await firstPendingMatchOf(t);

			const res = await request.patch({
				path: `/v1/tournaments/${t.tournamentId}/matches/${m.match_id}`,
				as: t.admin,
				body: { winner_slot_id: null, status: "complete" },
			});

			await expectErrorCode(res, {
				status: 400,
				code: "WINNER_REQUIRED_FOR_STATUS",
			});
		});
	});

	describe("cross-tournament authz", () => {
		it("returns 404 for a match in a different tournament", async () => {
			const a = await makeTournament({
				advanceTo: "swiss-round-1-generated",
			});
			const b = await makeTournament({
				advanceTo: "swiss-round-1-generated",
				admin: a.admin,
			});
			const bMatch = await firstPendingMatchOf(b);

			const res = await request.patch({
				path: `/v1/tournaments/${a.tournamentId}/matches/${bMatch.match_id}`,
				as: a.admin,
				body: { winner_slot_id: bMatch.slot_a_id, status: "complete" },
			});

			await expectErrorCode(res, { status: 404, code: "MATCH_NOT_FOUND" });
		});

		it("returns 403 to an admin of a different tournament", async () => {
			const t = await makeTournament({
				advanceTo: "swiss-round-1-generated",
			});
			const otherAdmin = await makeUser();
			await makeTournament({ admin: otherAdmin });
			const m = await firstPendingMatchOf(t);

			const res = await request.patch({
				path: `/v1/tournaments/${t.tournamentId}/matches/${m.match_id}`,
				as: otherAdmin,
				body: { winner_slot_id: m.slot_a_id, status: "complete" },
			});

			await expectErrorCode(res, {
				status: 403,
				code: "NOT_TOURNAMENT_ADMIN",
			});
		});
	});

	describe("championship: the match an edit feeds (#488)", () => {
		function patchMatch(
			t: TestTournament,
			match: MatchRow,
			body: Record<string, unknown>,
		): Promise<Response> {
			return request.patch({
				path: `/v1/tournaments/${t.tournamentId}/matches/${match.match_id}`,
				as: t.admin,
				body,
			});
		}

		it("replaces the pending fed match when the winner flips", async () => {
			const { t, qf1, qf2, sf1 } = await makeChampionshipAtSemifinal1();
			expect([sf1.slot_a_id, sf1.slot_b_id]).toEqual([
				qf1.slot_a_id,
				qf2.slot_a_id,
			]);

			await reportMatch(t, qf1.match_id, qf1.slot_b_id!);

			// Quarterfinal 1's new winner is seed 8 and quarterfinal 2's is
			// seed 4, so seed 4 takes seat A.
			const rebuilt = (await championshipMatchAt(t, 2, 1))!;
			expect(rebuilt.match_id).not.toBe(sf1.match_id);
			expect(rebuilt.status).toBe("pending");
			expect([rebuilt.slot_a_id, rebuilt.slot_b_id]).toEqual([
				qf2.slot_a_id,
				qf1.slot_b_id,
			]);
			expect((await t.matches()).some((m) => m.match_id === sf1.match_id)).toBe(
				false,
			);
		});

		it("deletes the pending fed match when the result is reverted, and leaves it uncreated", async () => {
			const { t, qf1, sf1 } = await makeChampionshipAtSemifinal1();

			await expectOk(await patchMatch(t, qf1, { status: "pending" }));

			expect(await championshipMatchAt(t, 2, 1)).toBeUndefined();
			expect((await t.matches()).some((m) => m.match_id === sf1.match_id)).toBe(
				false,
			);
		});

		it("deletes the fed match's casters and picks with it", async () => {
			const { t, qf1, sf1 } = await makeChampionshipAtSemifinal1();
			const fan = await makeUser();
			await env.SHARE_DB.batch([
				env.SHARE_DB.prepare(
					`INSERT INTO tournament_match_casters (match_id, part_id, user_id)
					 VALUES (?, 'p1', ?)`,
				).bind(sf1.match_id, fan.userId),
				env.SHARE_DB.prepare(
					`INSERT INTO tournament_predictions
					   (match_id, user_id, tournament_id, picked_slot_id)
					 VALUES (?, ?, ?, ?)`,
				).bind(sf1.match_id, fan.userId, t.tournamentId, sf1.slot_a_id),
			]);

			await reportMatch(t, qf1.match_id, qf1.slot_b_id!);

			for (const table of [
				"tournament_match_casters",
				"tournament_predictions",
			]) {
				const row = await env.SHARE_DB.prepare(
					`SELECT COUNT(*) AS n FROM ${table} WHERE match_id = ?`,
				)
					.bind(sf1.match_id)
					.first<{ n: number }>();
				expect(row?.n, table).toBe(0);
			}
		});

		it("refuses a winner flip or a revert once the fed match is reported", async () => {
			const { t, qf1, sf1 } = await makeChampionshipAtSemifinal1();
			await reportMatch(t, sf1.match_id, sf1.slot_a_id);

			await expectErrorCode(
				await patchMatch(t, qf1, {
					winner_slot_id: qf1.slot_b_id,
					status: "complete",
				}),
				{ status: 409, code: "DOWNSTREAM_BLOCKED" },
			);
			await expectErrorCode(await patchMatch(t, qf1, { status: "pending" }), {
				status: 409,
				code: "DOWNSTREAM_BLOCKED",
			});

			const qf1After = (await championshipMatchAt(t, 1, 1))!;
			expect(qf1After.winner_slot_id).toBe(qf1.slot_a_id);
			const sf1After = (await championshipMatchAt(t, 2, 1))!;
			expect(sf1After.match_id).toBe(sf1.match_id);
			expect(sf1After.winner_slot_id).toBe(sf1.slot_a_id);
		});

		it("allows an edit that keeps the winner once the fed match is reported", async () => {
			const { t, qf1, sf1 } = await makeChampionshipAtSemifinal1();
			await reportMatch(t, sf1.match_id, sf1.slot_a_id);

			const body = await expectOk<{ match: MatchRow }>(
				await patchMatch(t, qf1, {
					winner_slot_id: qf1.slot_a_id,
					status: "forfeit",
				}),
			);
			expect(body.match.status).toBe("forfeit");
			expect((await championshipMatchAt(t, 2, 1))!.match_id).toBe(sf1.match_id);
		});

		it("records a result on a pending match while a later round has reported matches", async () => {
			const { t, sf1 } = await makeChampionshipAtSemifinal1();
			await reportMatch(t, sf1.match_id, sf1.slot_a_id);
			const qf3 = (await championshipMatchAt(t, 1, 3))!;
			const qf4 = (await championshipMatchAt(t, 1, 4))!;

			await reportMatch(t, qf3.match_id, qf3.slot_b_id!);
			await reportMatch(t, qf4.match_id, qf4.slot_a_id);

			// Seed 7 won quarterfinal 3 and seed 3 won quarterfinal 4, so
			// seed 3 takes seat A.
			const sf2 = (await championshipMatchAt(t, 2, 2))!;
			expect([sf2.slot_a_id, sf2.slot_b_id]).toEqual([
				qf4.slot_a_id,
				qf3.slot_b_id,
			]);
		});

		describe("with the edited match's winner in seat B of the fed match (#506)", () => {
			it("seats the better seed first, whichever feeder it won", async () => {
				const { qf1, qf2, sf1 } = await makeChampionshipAtSemifinal1("b");
				expect([sf1.slot_a_id, sf1.slot_b_id]).toEqual([
					qf2.slot_a_id,
					qf1.slot_b_id,
				]);
			});

			it("keeps the pending fed match on an edit that keeps the winner", async () => {
				const { t, qf1, sf1 } = await makeChampionshipAtSemifinal1("b");

				await expectOk(
					await patchMatch(t, qf1, {
						winner_slot_id: qf1.slot_b_id,
						status: "forfeit",
					}),
				);

				expect((await championshipMatchAt(t, 2, 1))!.match_id).toBe(
					sf1.match_id,
				);
			});

			it("allows an edit that keeps the winner once the fed match is reported, and refuses a flip", async () => {
				const { t, qf1, sf1 } = await makeChampionshipAtSemifinal1("b");
				await reportMatch(t, sf1.match_id, sf1.slot_a_id);

				await expectOk(
					await patchMatch(t, qf1, {
						winner_slot_id: qf1.slot_b_id,
						status: "forfeit",
					}),
				);
				await expectErrorCode(
					await patchMatch(t, qf1, {
						winner_slot_id: qf1.slot_a_id,
						status: "complete",
					}),
					{ status: 409, code: "DOWNSTREAM_BLOCKED" },
				);

				const qf1After = (await championshipMatchAt(t, 1, 1))!;
				expect(qf1After.winner_slot_id).toBe(qf1.slot_b_id);
				expect(qf1After.status).toBe("forfeit");
			});
		});
	});
});
