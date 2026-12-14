// Idempotency of maybeAdvanceAfterMatchReport — the safety property behind
// "parallel last-match reports". When the last pending match of a round/phase
// reports, auto-advance closes the round and (for swiss) generates the next one
// or (for the championship final) completes the tournament. If two reports race
// to close the same round, both advance calls can pass the
// `roundMatches.some(pending)` gate; the second must be a no-op.
//
// The integration runner is single-threaded, so this can't reproduce a true
// race. Instead it pins the guards that make a race safe: the downstream-exists
// check and the status-scoped WHERE clauses. The DB-level backstop for Swiss —
// the UNIQUE(tournament_id, phase, division, round_number) index on
// tournament_rounds combined with the transactional batch in advance — is what
// makes a genuinely concurrent duplicate-insert fail atomically. That index
// does not cover a championship round, whose division is NULL; there the
// round insert checks for an existing row and the match insert does nothing
// on a conflict with UNIQUE(round_id, match_index) (#488). Concurrent advance
// calls interleave at their awaits, so both read the bracket before either
// writes, which is the race those guards are for.

import { applyD1Migrations, env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { expectOk } from "../../helpers/assertions";
import {
	championshipMatchAt,
	makeChampionship,
	makeTournament,
	type TestTournament,
} from "../../helpers/builders";
import { request } from "../../helpers/requests";
import {
	fedMatchStatements,
	maybeAdvanceAfterMatchReport,
} from "../../../src/tournament/admin";

beforeAll(async () => {
	await applyD1Migrations(env.SHARE_DB, env.TEST_MIGRATIONS);
});

// `cloudflare:test`'s env is the wrangler.toml bindings, so it has no
// EVENTS_DB — that handle is derived per-request by `routeEnv` in index.ts,
// which these direct handler calls bypass. Mirror the derivation rather than
// calling with an env shape production never sees: `logSystemTournamentAction`
// would throw on `undefined.prepare` and land in auto-advance's catch, turning
// a missing binding into a swallowed `tournament_auto_advance_failed`. Nothing
// typechecks test/ (tsconfig includes src/**/*.ts only), so the compiler
// won't catch it either.
const handlerEnv = { ...env, EVENTS_DB: env.SHARE_DB };

async function reportMatch(
	tournamentId: string,
	matchId: string,
	winnerSlotId: string,
	as: { sessionToken: string },
): Promise<void> {
	await expectOk(
		await request.patch({
			path: `/v1/tournaments/${tournamentId}/matches/${matchId}`,
			as,
			body: { winner_slot_id: winnerSlotId, status: "complete" },
		}),
	);
}

describe("idempotent auto-advance (parallel last-match reports)", () => {
	it("re-running advance after a swiss round closes does not generate a duplicate next round", async () => {
		const t = await makeTournament({
			slotsPerDivision: 4,
			advanceTo: "swiss-round-1-generated",
		});

		// Division-A round 1 (4 slots → 2 matches, no byes).
		const aR1 = (await t.rounds()).find(
			(r) => r.phase === "swiss" && r.division === "A" && r.round_number === 1,
		)!;
		const aMatches = (await t.matches()).filter(
			(m) => m.round_id === aR1.round_id && m.status !== "bye",
		);
		expect(aMatches.length).toBeGreaterThan(0);

		// Report every division-A match; the last one's report fires advance,
		// closing round 1 and generating round 2 for division A.
		for (const m of aMatches) {
			await reportMatch(t.tournamentId, m.match_id, m.slot_a_id, t.admin);
		}
		const lastMatch = aMatches[aMatches.length - 1];

		const aRoundsAfter = (await t.rounds()).filter(
			(r) => r.phase === "swiss" && r.division === "A",
		);
		expect(aRoundsAfter.filter((r) => r.round_number === 2)).toHaveLength(1);
		expect(aRoundsAfter.find((r) => r.round_id === aR1.round_id)?.status).toBe(
			"complete",
		);

		// Re-run advance for the same final match — simulates a second racing
		// report's advance call landing after round 1 is already closed and
		// round 2 already exists. Must be a no-op.
		await maybeAdvanceAfterMatchReport(handlerEnv, lastMatch.match_id);

		const aRoundsFinal = (await t.rounds()).filter(
			(r) => r.phase === "swiss" && r.division === "A",
		);
		expect(aRoundsFinal.filter((r) => r.round_number === 2)).toHaveLength(1);
		expect(aRoundsFinal).toHaveLength(aRoundsAfter.length);
	});

	it("re-running advance after the championship final does not un-complete or duplicate", async () => {
		// Drive a full 1-round-swiss → championship, mirroring flow.test.ts.
		const t = await makeTournament({ slotsPerDivision: 4 });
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
			await reportMatch(t.tournamentId, m.match_id, m.slot_a_id, t.admin);
		}
		await expectOk(
			await request.post({
				path: `/v1/tournaments/${t.tournamentId}/transition-championship`,
				as: t.admin,
			}),
		);

		// Report the semifinals; auto-advance spawns the final.
		const champR1 = (await t.rounds()).find(
			(r) => r.phase === "championship" && r.round_number === 1,
		)!;
		for (const m of (await t.matches()).filter(
			(m) => m.round_id === champR1.round_id,
		)) {
			await reportMatch(t.tournamentId, m.match_id, m.slot_a_id, t.admin);
		}

		const champR2 = (await t.rounds()).find(
			(r) => r.phase === "championship" && r.round_number === 2,
		)!;
		const finals = (await t.matches()).filter(
			(m) => m.round_id === champR2.round_id,
		);
		expect(finals).toHaveLength(1);
		const final = finals[0];

		// Report the final → tournament completes.
		await reportMatch(t.tournamentId, final.match_id, final.slot_a_id, t.admin);
		expect((await t.refresh()).status).toBe("complete");
		const roundCountBefore = (await t.rounds()).length;

		// Re-run advance for the final — must not add a round or change status.
		await maybeAdvanceAfterMatchReport(handlerEnv, final.match_id);
		expect((await t.refresh()).status).toBe("complete");
		expect((await t.rounds()).length).toBe(roundCountBefore);
	});

	// Decide championship matches without the report path, so no advance has
	// run for them yet.
	async function decideWithoutAdvance(
		matchIds: readonly string[],
	): Promise<void> {
		for (const id of matchIds) {
			await env.SHARE_DB.prepare(
				`UPDATE tournament_matches
				 SET status = 'complete', winner_slot_id = slot_a_id
				 WHERE match_id = ?`,
			)
				.bind(id)
				.run();
		}
	}

	async function semifinals(t: TestTournament) {
		const rounds = (await t.rounds()).filter(
			(r) => r.phase === "championship" && r.round_number === 2,
		);
		const matches = (await t.matches()).filter((m) =>
			rounds.some((r) => r.round_id === m.round_id),
		);
		return { rounds, matches };
	}

	it("creates a championship match once when both of its feeders advance at the same time", async () => {
		const t = await makeChampionship({ qualifiers: 8 });
		const qf1 = (await championshipMatchAt(t, 1, 1))!;
		const qf2 = (await championshipMatchAt(t, 1, 2))!;
		await decideWithoutAdvance([qf1.match_id, qf2.match_id]);

		await Promise.all([
			maybeAdvanceAfterMatchReport(handlerEnv, qf1.match_id),
			maybeAdvanceAfterMatchReport(handlerEnv, qf2.match_id),
		]);

		const { rounds, matches } = await semifinals(t);
		expect(rounds).toHaveLength(1);
		expect(matches.map((m) => m.match_index)).toEqual([1]);
	});

	it("creates one round row and both matches when two pairs of a round become ready at the same time", async () => {
		const t = await makeChampionship({ qualifiers: 8 });
		const qfs = await Promise.all(
			[1, 2, 3, 4].map(async (k) => (await championshipMatchAt(t, 1, k))!),
		);
		await decideWithoutAdvance(qfs.map((m) => m.match_id));

		await Promise.all(
			qfs.map((m) => maybeAdvanceAfterMatchReport(handlerEnv, m.match_id)),
		);

		const { rounds, matches } = await semifinals(t);
		expect(rounds).toHaveLength(1);
		expect(matches.map((m) => m.match_index).sort()).toEqual([1, 2]);
		const numbers = matches.map((m) => m.match_number);
		expect(new Set(numbers).size).toBe(2);
		// The quarterfinal round closed once, with every match decided.
		const qfRound = (await t.rounds()).find(
			(r) => r.phase === "championship" && r.round_number === 1,
		)!;
		expect(qfRound.status).toBe("complete");
	});

	// A championship edit reads the fed match before it writes, and another
	// request can create or report that match in between. The write finds the
	// fed match by bracket position itself, so these run the edit's batch
	// with no read before it: the fed match is one the edit never saw.
	async function flipWinnerBatch(
		t: TestTournament,
		qf1: { match_id: string; slot_b_id: string | null },
	) {
		const fed = fedMatchStatements(
			handlerEnv,
			t.tournamentId,
			{ round_number: 1, match_index: 1 },
			qf1.match_id,
			qf1.slot_b_id,
		);
		return env.SHARE_DB.batch([
			env.SHARE_DB.prepare(
				`UPDATE tournament_matches SET winner_slot_id = ?
				 WHERE match_id = ? ${fed.guardSql}`,
			).bind(qf1.slot_b_id, qf1.match_id, ...fed.guardBinds),
			fed.deleteStatement,
		]);
	}

	it("deletes a pending fed match the edit did not read", async () => {
		const t = await makeChampionship({ qualifiers: 8 });
		const qf1 = (await championshipMatchAt(t, 1, 1))!;
		const qf2 = (await championshipMatchAt(t, 1, 2))!;
		for (const m of [qf1, qf2]) {
			await reportMatch(t.tournamentId, m.match_id, m.slot_a_id, t.admin);
		}
		const sf1 = (await championshipMatchAt(t, 2, 1))!;

		const results = await flipWinnerBatch(t, qf1);

		expect(results[0].meta.changes).toBe(1);
		expect(results[1].results).toEqual([
			{ match_id: sf1.match_id, match_number: sf1.match_number },
		]);
		expect(await championshipMatchAt(t, 2, 1)).toBeUndefined();
	});

	it("leaves the edit unwritten when the fed match it did not read is reported", async () => {
		const t = await makeChampionship({ qualifiers: 8 });
		const qf1 = (await championshipMatchAt(t, 1, 1))!;
		const qf2 = (await championshipMatchAt(t, 1, 2))!;
		for (const m of [qf1, qf2]) {
			await reportMatch(t.tournamentId, m.match_id, m.slot_a_id, t.admin);
		}
		const sf1 = (await championshipMatchAt(t, 2, 1))!;
		await reportMatch(t.tournamentId, sf1.match_id, sf1.slot_a_id, t.admin);

		const results = await flipWinnerBatch(t, qf1);

		expect(results[0].meta.changes).toBe(0);
		expect(results[1].results).toEqual([]);
		expect((await championshipMatchAt(t, 1, 1))!.winner_slot_id).toBe(
			qf1.slot_a_id,
		);
		expect((await championshipMatchAt(t, 2, 1))!.match_id).toBe(sf1.match_id);
	});
});
