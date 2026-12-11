// Behavior tests for championship predictions (docs/tournament-predictions-design.md):
//   GET    /v1/tournaments/:id/predictions
//   POST   /v1/tournaments/:id/matches/:match_id/prediction
//   DELETE /v1/tournaments/:id/matches/:match_id/prediction
//   POST   /v1/tournaments/:id/predictions/champion
//   DELETE /v1/tournaments/:id/predictions/champion
//
// Fixture: 4 qualifiers, so a 2-round bracket. Semifinals are worth 8, the
// Final 16, a correct champion 16.

import { applyD1Migrations, env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { expectErrorCode, expectOk } from "../../helpers/assertions";
import {
	makeTournament,
	makeUser,
	type TestTournament,
	type TestUser,
} from "../../helpers/builders";
import { request } from "../../helpers/requests";
import type { MatchRow } from "../../../src/tournament/data";
import type { PredictionsResponse } from "../../../src/tournament/predictions";

beforeAll(async () => {
	await applyD1Migrations(env.SHARE_DB, env.TEST_MIGRATIONS);
});

const PAST = "2020-01-01T18:00:00.000Z";
const FUTURE = "2099-01-01T18:00:00.000Z";

interface Fixture {
	t: TestTournament;
	players: TestUser[];
	semis: MatchRow[];
}

// Swiss of one round where every slot_a wins: 4 clinchers, then the
// championship transition. Every slot is owned, so participant checks apply.
async function setup(): Promise<Fixture> {
	const A = [
		await makeUser(),
		await makeUser(),
		await makeUser(),
		await makeUser(),
	];
	const B = [
		await makeUser(),
		await makeUser(),
		await makeUser(),
		await makeUser(),
	];
	const t = await makeTournament({ slotOwners: { A, B } });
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
		await report(t, m.match_id, m.slot_a_id);
	}
	await expectOk(
		await request.post({
			path: `/v1/tournaments/${t.tournamentId}/transition-championship`,
			as: t.admin,
		}),
	);
	return { t, players: [...A, ...B], semis: await championshipMatches(t, 1) };
}

async function championshipMatches(
	t: TestTournament,
	roundNumber: number,
): Promise<MatchRow[]> {
	const round = (await t.rounds()).find(
		(r) => r.phase === "championship" && r.round_number === roundNumber,
	)!;
	return (await t.matches()).filter(
		(m) => m.round_id === round.round_id && m.status !== "bye",
	);
}

async function report(t: TestTournament, matchId: string, winner: string) {
	await expectOk(
		await request.patch({
			path: `/v1/tournaments/${t.tournamentId}/matches/${matchId}`,
			as: t.admin,
			body: { winner_slot_id: winner, status: "complete" },
		}),
	);
}

async function schedule(t: TestTournament, matchId: string, when: string) {
	await expectOk(
		await request.patch({
			path: `/v1/tournaments/${t.tournamentId}/matches/${matchId}/schedule`,
			as: t.admin,
			body: { parts: [{ scheduled_at: when, casters: [], streams: [] }] },
		}),
	);
}

async function substitute(t: TestTournament, slotId: string) {
	await expectOk(
		await request.patch({
			path: `/v1/tournaments/${t.tournamentId}/slots/${slotId}`,
			as: t.admin,
			body: { discord_username: "the_substitute" },
		}),
	);
}

function pick(
	t: TestTournament,
	matchId: string,
	as: TestUser,
	slotId: string,
) {
	return request.post({
		path: `/v1/tournaments/${t.tournamentId}/matches/${matchId}/prediction`,
		as,
		body: { slot_id: slotId },
	});
}

function pickChampion(t: TestTournament, as: TestUser, slotId: string) {
	return request.post({
		path: `/v1/tournaments/${t.tournamentId}/predictions/champion`,
		as,
		body: { slot_id: slotId },
	});
}

async function read(t: TestTournament, as?: TestUser) {
	return expectOk<PredictionsResponse>(
		await request.get({
			path: `/v1/tournaments/${t.slug}/predictions`,
			as,
		}),
	);
}

function entry(body: PredictionsResponse, matchId: string) {
	return body.matches.find((m) => m.match_id === matchId)!;
}

describe("championship predictions", () => {
	it("hides other people's picks until the match is decided, then reveals the split and scores it", async () => {
		const { t, semis } = await setup();
		const [m] = semis;
		const alice = await makeUser();
		const bob = await makeUser();
		expect((await pick(t, m.match_id, alice, m.slot_a_id)).status).toBe(204);
		expect((await pick(t, m.match_id, bob, m.slot_b_id!)).status).toBe(204);

		const beforeRead = await read(t, alice);
		const before = entry(beforeRead, m.match_id);
		expect(before).toMatchObject({
			pick_count: 2,
			split: null,
			points: 8,
			locked: false,
			can_pick: true,
			my_pick: { slot_id: m.slot_a_id, outcome: "open" },
		});
		// Both on 0 points: a full tie shares the rank.
		expect(beforeRead.leaderboard.map((r) => r.rank)).toEqual([1, 1]);
		const anon = entry(await read(t), m.match_id);
		expect(anon).toMatchObject({
			pick_count: 2,
			my_pick: null,
			can_pick: false,
		});

		await report(t, m.match_id, m.slot_a_id);
		const after = await read(t, alice);
		expect(after.round_points).toEqual([8, 16]);
		expect(entry(after, m.match_id)).toMatchObject({
			split: { [m.slot_a_id]: 1, [m.slot_b_id!]: 1 },
			my_pick: { outcome: "correct" },
			locked: true,
		});
		expect(after.leaderboard.map((r) => [r.user_id, r.points, r.rank])).toEqual(
			[
				[alice.userId, 8, 1],
				[bob.userId, 0, 2],
			],
		);
	});

	it("players can't predict their own match, only the others", async () => {
		const { t, semis, players } = await setup();
		const [m, other] = semis;
		const slot = (await env.SHARE_DB.prepare(
			"SELECT user_id FROM tournament_slots WHERE slot_id = ?",
		)
			.bind(m.slot_a_id)
			.first<{ user_id: string }>())!;
		const player = players.find((p) => p.userId === slot.user_id)!;

		await expectErrorCode(await pick(t, m.match_id, player, m.slot_a_id), {
			status: 403,
			code: "PARTICIPANT_CANNOT_PREDICT",
		});
		expect(
			(await pick(t, other.match_id, player, other.slot_a_id)).status,
		).toBe(204);
		expect(entry(await read(t, player), m.match_id).can_pick).toBe(false);
	});

	it("closes at the first scheduled sitting, and rescheduling a played sitting doesn't reopen it", async () => {
		const { t, semis } = await setup();
		const [m] = semis;
		const alice = await makeUser();
		await schedule(t, m.match_id, FUTURE);
		expect((await pick(t, m.match_id, alice, m.slot_a_id)).status).toBe(204);

		await schedule(t, m.match_id, PAST);
		await expectErrorCode(await pick(t, m.match_id, alice, m.slot_b_id!), {
			status: 409,
			code: "PREDICTION_LOCKED",
		});

		await schedule(t, m.match_id, FUTURE);
		await expectErrorCode(await pick(t, m.match_id, alice, m.slot_b_id!), {
			status: 409,
			code: "PREDICTION_LOCKED",
		});
		expect(entry(await read(t, alice), m.match_id).my_pick).toEqual({
			slot_id: m.slot_a_id,
			outcome: "locked",
		});
	});

	it("a forfeit is a wash: no pick on it counts", async () => {
		const { t, semis } = await setup();
		const [m] = semis;
		const alice = await makeUser();
		await pick(t, m.match_id, alice, m.slot_a_id);
		await expectOk(
			await request.patch({
				path: `/v1/tournaments/${t.tournamentId}/matches/${m.match_id}`,
				as: t.admin,
				body: { winner_slot_id: m.slot_a_id, status: "forfeit" },
			}),
		);
		const body = await read(t, alice);
		expect(entry(body, m.match_id).my_pick?.outcome).toBe("void");
		expect(body.leaderboard[0]).toMatchObject({
			user_id: alice.userId,
			points: 0,
		});
	});

	it("a result set back to unplayed stays closed", async () => {
		const { t, semis } = await setup();
		const [m] = semis;
		const alice = await makeUser();
		await report(t, m.match_id, m.slot_a_id);
		await expectOk(
			await request.patch({
				path: `/v1/tournaments/${t.tournamentId}/matches/${m.match_id}`,
				as: t.admin,
				body: { winner_slot_id: null, status: "pending" },
			}),
		);
		await expectErrorCode(await pick(t, m.match_id, alice, m.slot_a_id), {
			status: 409,
			code: "PREDICTION_LOCKED",
		});
	});

	it("a substitute cancels the picks on that match, which stays open until its first sitting", async () => {
		const { t, semis } = await setup();
		const [m] = semis;
		const alice = await makeUser();
		await schedule(t, m.match_id, FUTURE);
		await pick(t, m.match_id, alice, m.slot_a_id);

		await substitute(t, m.slot_b_id!);
		expect(entry(await read(t, alice), m.match_id)).toMatchObject({
			pick_count: 0,
			locked: false,
			my_pick: { outcome: "void" },
		});
		expect((await pick(t, m.match_id, alice, m.slot_b_id!)).status).toBe(204);
		expect(entry(await read(t, alice), m.match_id)).toMatchObject({
			pick_count: 1,
			my_pick: { slot_id: m.slot_b_id, outcome: "open" },
		});
	});

	it("a substitute after the first sitting doesn't reopen the match", async () => {
		const { t, semis } = await setup();
		const [m] = semis;
		const alice = await makeUser();
		await pick(t, m.match_id, alice, m.slot_a_id);
		await schedule(t, m.match_id, PAST);

		await substitute(t, m.slot_b_id!);
		expect(entry(await read(t, alice), m.match_id)).toMatchObject({
			pick_count: 0,
			locked: true,
			my_pick: { outcome: "void" },
		});
		await expectErrorCode(await pick(t, m.match_id, alice, m.slot_b_id!), {
			status: 409,
			code: "PREDICTION_LOCKED",
		});
	});

	it("the champion pick closes when the first round has locked, and scores 16 when right", async () => {
		const { t, semis } = await setup();
		const [s1, s2] = semis;
		const alice = await makeUser();
		const bob = await makeUser();
		expect((await pickChampion(t, alice, s1.slot_a_id)).status).toBe(204);
		expect((await pickChampion(t, bob, s2.slot_a_id)).status).toBe(204);
		expect((await read(t, alice)).champion).toMatchObject({
			open: true,
			pick_count: 2,
			split: null,
			my_pick: { slot_id: s1.slot_a_id, outcome: "pending" },
		});

		await report(t, s1.match_id, s1.slot_a_id);
		await report(t, s2.match_id, s2.slot_b_id!);
		await expectErrorCode(await pickChampion(t, alice, s2.slot_b_id!), {
			status: 409,
			code: "PREDICTION_LOCKED",
		});
		expect((await read(t, bob)).champion.my_pick?.outcome).toBe("wrong");

		const [final] = await championshipMatches(t, 2);
		expect(entry(await read(t, alice), final.match_id).points).toBe(16);
		await report(t, final.match_id, s1.slot_a_id);

		const body = await read(t, alice);
		expect(body.champion).toMatchObject({
			open: false,
			split: { [s1.slot_a_id]: 1, [s2.slot_a_id]: 1 },
			my_pick: { outcome: "correct" },
		});
		expect(body.leaderboard[0]).toMatchObject({
			user_id: alice.userId,
			points: 16,
			champion_correct: true,
		});
	});

	it("a champion pick on a replaced player stays void once the tournament is complete", async () => {
		const { t, semis } = await setup();
		const [s1, s2] = semis;
		const alice = await makeUser();
		expect((await pickChampion(t, alice, s2.slot_b_id!)).status).toBe(204);
		await substitute(t, s2.slot_b_id!);
		expect((await read(t, alice)).champion).toMatchObject({
			pick_count: 0,
			my_pick: { outcome: "void" },
		});

		await report(t, s1.match_id, s1.slot_a_id);
		await report(t, s2.match_id, s2.slot_a_id);
		const [final] = await championshipMatches(t, 2);
		await report(t, final.match_id, s1.slot_a_id);

		expect((await read(t, alice)).champion).toMatchObject({
			pick_count: 0,
			split: {},
			my_pick: { outcome: "void" },
		});
	});

	it("clears a pick while it is open, answers 204 when there is none, and refuses once locked", async () => {
		const { t, semis } = await setup();
		const [m] = semis;
		const alice = await makeUser();
		const clear = () =>
			request.delete({
				path: `/v1/tournaments/${t.tournamentId}/matches/${m.match_id}/prediction`,
				as: alice,
			});
		const clearChampion = () =>
			request.delete({
				path: `/v1/tournaments/${t.tournamentId}/predictions/champion`,
				as: alice,
			});

		expect((await pick(t, m.match_id, alice, m.slot_a_id)).status).toBe(204);
		expect((await pickChampion(t, alice, m.slot_a_id)).status).toBe(204);
		expect((await clear()).status).toBe(204);
		expect((await clearChampion()).status).toBe(204);
		const cleared = await read(t, alice);
		expect(entry(cleared, m.match_id)).toMatchObject({
			pick_count: 0,
			my_pick: null,
		});
		expect(cleared.champion).toMatchObject({ pick_count: 0, my_pick: null });
		expect((await clear()).status).toBe(204);
		expect((await clearChampion()).status).toBe(204);

		expect((await pick(t, m.match_id, alice, m.slot_a_id)).status).toBe(204);
		await schedule(t, m.match_id, PAST);
		await expectErrorCode(await clear(), {
			status: 409,
			code: "PREDICTION_LOCKED",
		});
	});

	it("spends the prediction budget only on a write that commits", async () => {
		const { t, semis } = await setup();
		const [m] = semis;
		const alice = await makeUser();
		const spent = async () =>
			(await env.SHARE_DB.prepare(
				`SELECT COUNT(*) AS n FROM events
				 WHERE event_type = 'tournament_prediction' AND user_id = ?`,
			)
				.bind(alice.userId)
				.first<{ n: number }>())!.n;

		const swiss = (await t.matches()).find((x) => x.status === "complete")!;
		await expectErrorCode(
			await pick(t, swiss.match_id, alice, swiss.slot_a_id),
			{ status: 409, code: "NOT_PREDICTABLE" },
		);
		expect(await spent()).toBe(0);

		expect((await pick(t, m.match_id, alice, m.slot_a_id)).status).toBe(204);
		expect(await spent()).toBe(1);
	});

	it("the tournament detail says whether anyone has predicted", async () => {
		const { t, semis } = await setup();
		const [m] = semis;
		const hasPredictions = async () =>
			(
				await expectOk<{ tournament: { has_predictions: boolean } }>(
					await request.get({ path: `/v1/tournaments/${t.slug}/page` }),
				)
			).tournament.has_predictions;
		expect(await hasPredictions()).toBe(false);
		expect((await pickChampion(t, await makeUser(), m.slot_a_id)).status).toBe(
			204,
		);
		expect(await hasPredictions()).toBe(true);
	});

	it("only championship matches take picks", async () => {
		const { t } = await setup();
		const alice = await makeUser();
		const swiss = (await t.matches()).find((m) => m.status === "complete")!;
		await expectErrorCode(
			await pick(t, swiss.match_id, alice, swiss.slot_a_id),
			{
				status: 409,
				code: "NOT_PREDICTABLE",
			},
		);
	});
});
