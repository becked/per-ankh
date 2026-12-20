// GET /v1/tournaments/:id/latest-game — the game linked to the tournament's
// most recently reported completed match, which /games shows for the featured
// tournament.
//
// The fixture's Round 1 matches are written straight to their reported state:
// the report path links no game, and what this read decides is which match
// wins, not how a match gets reported.

import { applyD1Migrations, env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { expectErrorCode, expectOk } from "../../helpers/assertions";
import {
	makeTournament,
	makeUser,
	type TestTournament,
} from "../../helpers/builders";
import { seedGame } from "../../helpers/games";
import { request } from "../../helpers/requests";

beforeAll(async () => {
	await applyD1Migrations(env.SHARE_DB, env.TEST_MIGRATIONS);
});

interface LatestBody {
	latest: {
		tournament: { slug: string; division_a_name: string };
		match: {
			match_id: string;
			game_id: string;
			phase: string;
			round_number: number;
		};
		game: { game_id: string };
		map_version: string;
	} | null;
}

// Marks a match complete with a linked game, reported at `reportedAt`.
async function complete(
	matchId: string,
	gameId: string,
	reportedAt: string | null,
): Promise<void> {
	await env.SHARE_DB.prepare(
		`UPDATE tournament_matches
		 SET status = 'complete', winner_slot_id = slot_a_id, game_id = ?,
		     reported_at = ?
		 WHERE match_id = ?`,
	)
		.bind(gameId, reportedAt, matchId)
		.run();
}

async function latest(t: TestTournament): Promise<LatestBody["latest"]> {
	const body = await expectOk<LatestBody>(
		await request.get({ path: `/v1/tournaments/${t.slug}/latest-game` }),
	);
	return body.latest;
}

async function fixture(): Promise<{
	t: TestTournament;
	matchIds: string[];
	uploader: Awaited<ReturnType<typeof makeUser>>;
}> {
	const t = await makeTournament({ advanceTo: "swiss-round-1-generated" });
	const matchIds = (await t.matches()).map((m) => m.match_id);
	return { t, matchIds, uploader: await makeUser() };
}

describe("GET /v1/tournaments/:id/latest-game", () => {
	it("is null before a completed match links a game", async () => {
		const { t } = await fixture();
		expect(await latest(t)).toBeNull();
	});

	it("picks the most recently reported match, and serves its game's card", async () => {
		const { t, matchIds, uploader } = await fixture();
		const older = await seedGame(uploader, { isPublic: true });
		const newer = await seedGame(uploader, { isPublic: true });
		await complete(matchIds[0], older, "2026-06-01 10:00:00");
		await complete(matchIds[1], newer, "2026-06-02 10:00:00");

		const got = await latest(t);
		expect(got?.match.match_id).toBe(matchIds[1]);
		expect(got?.match.game_id).toBe(newer);
		expect(got?.match.phase).toBe("swiss");
		expect(got?.match.round_number).toBe(1);
		expect(got?.game.game_id).toBe(newer);
		expect(got?.tournament.slug).toBe(t.slug);
		// The game's updated_at, which the band's map picture URL carries.
		const row = await env.SHARE_DB.prepare(
			"SELECT updated_at FROM games WHERE game_id = ?",
		)
			.bind(newer)
			.first<{ updated_at: string }>();
		expect(got?.map_version).toBe(row?.updated_at);
	});

	it("sorts a match with no reported_at after every match that has one", async () => {
		const { t, matchIds, uploader } = await fixture();
		const reported = await seedGame(uploader, { isPublic: true });
		const unreported = await seedGame(uploader, { isPublic: true });
		await complete(matchIds[0], reported, "2026-06-01 10:00:00");
		await complete(matchIds[1], unreported, null);

		expect((await latest(t))?.match.match_id).toBe(matchIds[0]);
	});

	it("skips a match whose game is private", async () => {
		const { t, matchIds, uploader } = await fixture();
		const shown = await seedGame(uploader, { isPublic: true });
		const hidden = await seedGame(uploader, { isPublic: false });
		await complete(matchIds[0], shown, "2026-06-01 10:00:00");
		await complete(matchIds[1], hidden, "2026-06-02 10:00:00");

		expect((await latest(t))?.game.game_id).toBe(shown);
	});

	it("is 404 for an unknown tournament", async () => {
		await expectErrorCode(
			await request.get({ path: "/v1/tournaments/no-such-event/latest-game" }),
			{ status: 404, code: "TOURNAMENT_NOT_FOUND" },
		);
	});
});
