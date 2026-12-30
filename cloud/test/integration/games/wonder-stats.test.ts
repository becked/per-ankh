// Integration tests for the wonder slice of the stats bundle.
//
// The interesting part is the denominator: a player counts as *eligible* for a
// wonder only when all three gates are open — the wonder was enabled in that
// game (Old World disables most of them per game), the player held a city at
// the wonder's <CulturePrereq>, and no AI had already taken it off the board.
// These go through the real upload pipeline so the blob → wonder_events /
// game_wonder_pool / best_culture_level indexing is exercised end to end, then
// read back through GET /v1/users/:id/stats.

import { applyD1Migrations, env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { WONDER_CULTURE_PREREQ } from "../../../src/generated/wonders";
import { expectOk } from "../../helpers/assertions";
import { makeUser, type TestUser } from "../../helpers/builders";
import { postMultipart, request } from "../../helpers/requests";
import { buildUploadFormData } from "../../helpers/save-blob";

beforeAll(async () => {
	await applyD1Migrations(env.SHARE_DB, env.TEST_MIGRATIONS);
});

// Two wonders at opposite ends of the culture ladder, so one test player can
// clear one gate and not the other.
const WEAK_WONDER = "IMPROVEMENT_PYRAMIDS";
const LEGENDARY_WONDER = "IMPROVEMENT_CIRCUS_MAXIMUS";

// Everything except the two above — the shape of a real save, which enables a
// subset and disables the rest.
const DISABLE_ALL_BUT_TEST_WONDERS = Object.keys(WONDER_CULTURE_PREREQ).filter(
	(w) => w !== WEAK_WONDER && w !== LEGENDARY_WONDER,
);

type WonderRow = {
	wonder: string;
	// null when no pool-carrying game accounted for this wonder — distinct from
	// a zero, which says it was on the board and nobody qualified.
	eligible: number | null;
	rate: number | null;
	built: number;
	wins: number;
	win_rate: number | null;
	median_turn: number | null;
};

async function upload(
	user: TestUser,
	opts: Parameters<typeof buildUploadFormData>[0],
): Promise<void> {
	const form = await buildUploadFormData(opts);
	const res = await postMultipart({ path: "/v1/games", form, as: user });
	expect(res.status).toBe(201);
}

async function wonderStats(user: TestUser): Promise<Map<string, WonderRow>> {
	const bundle = await expectOk<{ wonderStats: WonderRow[] }>(
		await request.get({ path: `/v1/users/${user.userId}/stats`, as: user }),
	);
	return new Map(bundle.wonderStats.map((w) => [w.wonder, w]));
}

describe("wonder stats — eligibility", () => {
	it("counts a player as eligible only for enabled wonders they have the culture for", async () => {
		const user = await makeUser();
		await upload(user, {
			winnerIndex: 0,
			parserVersion: "2.12.0",
			disabledImprovements: DISABLE_ALL_BUT_TEST_WONDERS,
			cities: [{ owner: 0, cultureLevel: "CULTURE_WEAK" }],
			wonders: [{ player_id: 0, wonder: WEAK_WONDER, completed_turn: 30 }],
		});

		const stats = await wonderStats(user);
		// Enabled and within reach: one eligible player, who built it and won.
		expect(stats.get(WEAK_WONDER)).toMatchObject({
			eligible: 1,
			built: 1,
			wins: 1,
			win_rate: 1,
			median_turn: 30,
		});
		// Enabled, but a Weak-culture player can never start it — and a row
		// exists only for a wonder someone could build or did, so being enabled
		// isn't on its own enough to earn one.
		expect(stats.has(LEGENDARY_WONDER)).toBe(false);
		// Disabled in this game — absent for the same reason.
		expect(stats.has("IMPROVEMENT_ORACLE")).toBe(false);
	});

	it("counts an eligible wonder nobody built, which is the point of the denominator", async () => {
		const user = await makeUser();
		await upload(user, {
			winnerIndex: 0,
			parserVersion: "2.12.0",
			disabledImprovements: DISABLE_ALL_BUT_TEST_WONDERS,
			cities: [{ owner: 0, cultureLevel: "CULTURE_WEAK" }],
		});

		expect(
			await wonderStats(user).then((s) => s.get(WEAK_WONDER)),
		).toMatchObject({
			eligible: 1,
			built: 0,
			wins: 0,
			win_rate: null,
			median_turn: null,
		});
	});

	it("leaves out a wonder whose DLC the game doesn't have", async () => {
		// Older saves don't list a missing DLC's wonders as disabled. Nothing is
		// disabled here.
		const game = {
			winnerIndex: 0,
			parserVersion: "2.12.0",
			disabledImprovements: [],
			cities: [{ owner: 0, cultureLevel: "CULTURE_WEAK" }],
		};
		const without = await makeUser();
		await upload(without, {
			...game,
			enabledDlc: "DLC_CALAMITIES+DLC_WONDERS_AND_DYNASTIES",
		});
		const stats = await wonderStats(without);
		expect(stats.has("IMPROVEMENT_STUPA")).toBe(false);
		// From the DLC the game does have.
		expect(stats.get("IMPROVEMENT_YAZILIKAYA")).toMatchObject({ eligible: 1 });
		// From the base game.
		expect(stats.get(WEAK_WONDER)).toMatchObject({ eligible: 1 });

		const withDlc = await makeUser();
		await upload(withDlc, { ...game, enabledDlc: "DLC_EMPIRES_OF_THE_INDUS" });
		expect((await wonderStats(withDlc)).get("IMPROVEMENT_STUPA")).toMatchObject(
			{ eligible: 1 },
		);
	});

	it("reports no denominator, rather than a zero one, for a game with no pool", async () => {
		const user = await makeUser();
		// Same culture and the same build, but an older blob carries no
		// disabled-improvements list — so there's no pool, and the game adds
		// nothing to any denominator.
		await upload(user, {
			winnerIndex: 0,
			cities: [{ owner: 0, cultureLevel: "CULTURE_WEAK" }],
			wonders: [{ player_id: 0, wonder: WEAK_WONDER, completed_turn: 30 }],
		});

		const row = (await wonderStats(user)).get(WEAK_WONDER);
		// Zero here would say "available to nobody" directly above this
		// wonder's own build — null says we have nothing to divide by.
		expect(row?.eligible).toBeNull();
		expect(row?.rate).toBeNull();
		// The build itself is still indexed — it just has no denominator behind it.
		expect(row?.built ?? 0).toBe(1);
	});

	it("scopes a partly-covered wonder's builds to the games that supplied its denominator", async () => {
		const user = await makeUser();
		// The mixed case a real corpus is made of: the same wonder built in a
		// pooled game and in an older poolless one. Only the pooled game can
		// contribute eligibility, so only its build may be counted against it —
		// the chart prints the two as one fraction ("Built in N of E games"),
		// and a build the denominator never saw inflates every wonder on it.
		await upload(user, {
			winnerIndex: 0,
			parserVersion: "2.12.0",
			disabledImprovements: DISABLE_ALL_BUT_TEST_WONDERS,
			cities: [{ owner: 0, cultureLevel: "CULTURE_WEAK" }],
			wonders: [{ player_id: 0, wonder: WEAK_WONDER, completed_turn: 30 }],
		});
		await upload(user, {
			winnerIndex: 0,
			cities: [{ owner: 0, cultureLevel: "CULTURE_WEAK" }],
			wonders: [{ player_id: 0, wonder: WEAK_WONDER, completed_turn: 80 }],
		});

		expect((await wonderStats(user)).get(WEAK_WONDER)).toMatchObject({
			eligible: 1,
			built: 1,
			rate: 1,
			// The poolless build would drag this to turn 55 if it were counted.
			median_turn: 30,
		});
	});

	it("drops a wonder an AI took from the human's denominator", async () => {
		const user = await makeUser();
		await upload(user, {
			winnerIndex: 0,
			parserVersion: "2.12.0",
			disabledImprovements: DISABLE_ALL_BUT_TEST_WONDERS,
			// Legendary culture, so both test wonders are within reach and the
			// only thing separating them is who took them.
			cities: [{ owner: 0, cultureLevel: "CULTURE_LEGENDARY" }],
			aiPlayer: true,
			// The AI finishes it on turn 12; it's off the board from then on.
			wonders: [{ player_id: 2, wonder: WEAK_WONDER, completed_turn: 12 }],
		});

		const stats = await wonderStats(user);
		// Counting the human eligible here would read as them passing over a
		// wonder that wasn't theirs to build, and the AI's build can't offset
		// it — only human builds reach the numerator.
		expect(stats.has(WEAK_WONDER)).toBe(false);
		// The one the AI didn't take still counts, so this drops the wonder and
		// not the game.
		expect(stats.get(LEGENDARY_WONDER)).toMatchObject({
			eligible: 1,
			built: 0,
		});
	});

	it("drops a build whose builder the parser couldn't resolve", async () => {
		const user = await makeUser();
		await upload(user, {
			winnerIndex: 0,
			parserVersion: "2.12.0",
			disabledImprovements: DISABLE_ALL_BUT_TEST_WONDERS,
			cities: [{ owner: 0, cultureLevel: "CULTURE_WEAK" }],
			// A null nation is the parser's marker for "couldn't find the tile
			// owner"; it falls back to player_id 0, so indexing it would credit
			// whoever holds index 0 with someone else's wonder.
			wonders: [
				{ player_id: 0, wonder: WEAK_WONDER, completed_turn: 30, nation: null },
			],
		});

		expect((await wonderStats(user)).get(WEAK_WONDER)).toMatchObject({
			eligible: 1,
			built: 0,
		});
	});
});
