// The ad-hoc query endpoint, against real D1.
//
// The unit tests beside the compiler prove what SQL it emits; this proves the
// SQL runs and answers, which is the half a string assertion cannot reach.
//
// The corpus is one match uploaded by both of its players — the shape issue
// #272 names as the thing a count gets wrong. Two rows in `games`, two rows in
// `wonder_events`, four rows in `player_summaries`, four rows in
// `player_units_produced`, one match. Everything here turns on the difference
// between those numbers.

import { applyD1Migrations, env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import {
	makeTournament,
	makeUser,
	type TestUser,
} from "../../helpers/builders";
import { postMultipart, request } from "../../helpers/requests";
import { buildUploadFormData } from "../../helpers/save-blob";
import { cellLabel } from "../../../../src/lib/query/value-labels";
import { loadSelectionRosters } from "../../../src/query/handlers";
import { parseSelection } from "../../../src/query/select";

// Seat 0 is Egypt and seat 1 Rome (test/helpers/save-blob.ts). The issue's own
// question names Carthage; the nation is a bound value either way, and the
// fixture's roster is what decides which one is on the board.
const EGYPT = "NATION_EGYPT";
const PYRAMIDS = "IMPROVEMENT_PYRAMIDS";
const SCHEMER = "TRAIT_SCHEMER_ARCHETYPE";
const BALLISTA = "UNIT_BALLISTA";

// One match, by its own GameId. Both uploads carry it, which is what makes
// them two saves of one match rather than two matches.
const XML_GAME_ID = "MATCH-DOUBLE-UPLOAD";

let alice: TestUser;
let bob: TestUser;

const SHARED = {
	winnerIndex: 0 as const,
	match: { xmlGameId: XML_GAME_ID },
	// Alice's seat built the Pyramids and opened with a Schemer.
	wonders: [{ player_id: 0, wonder: PYRAMIDS, completed_turn: 30 }],
	rulers: [{ player: 0, archetype: SCHEMER }],
	// Alice trained 7 ballistae, Bob 3. Both uploads carry both seats, so the
	// sum over the raw rows is 20 and the answer is 7 and 3.
	units: [
		{ player: 0, unitType: BALLISTA, count: 7 },
		{ player: 1, unitType: BALLISTA, count: 3 },
	],
};

beforeAll(async () => {
	await applyD1Migrations(env.SHARE_DB, env.TEST_MIGRATIONS);
	alice = await makeUser({ displayName: "Alice" });
	bob = await makeUser({ displayName: "Bob" });

	// Each player uploads the same match from their own perspective, claiming
	// their own seat. Claiming it is also what links that seat's online id to
	// the account (captureOnlineIds), so the *other* upload's copy of the same
	// seat resolves to the same person.
	for (const [user, uploaderIndex] of [
		[alice, 0],
		[bob, 1],
	] as const) {
		const res = await postMultipart({
			path: "/v1/games",
			form: await buildUploadFormData({ ...SHARED, uploaderIndex }),
			as: user,
		});
		expect(res.status).toBe(201);
	}
});

// `null` is the anonymous caller. Not `undefined`, which a default parameter
// cannot tell from an omitted argument.
async function ask(qs: string, as: TestUser | null = alice): Promise<Response> {
	return request.get({ path: `/v1/query?${qs}`, as: as ?? undefined });
}

interface QueryBody {
	selection: string;
	columns: { key: string; label: string; role: string }[];
	rows: Record<string, string | number | null>[];
	row_count: number;
	measure: { key: string; unit: string };
}

async function rowsOf(qs: string): Promise<QueryBody["rows"]> {
	const res = await ask(qs);
	expect(res.status).toBe(200);
	return (await res.json<QueryBody>()).rows;
}

describe("the gate", () => {
	it("refuses an anonymous caller", async () => {
		const res = await ask("source=games&measure=matches", null);
		expect(res.status).toBe(401);
	});

	it("serves the catalog without one", async () => {
		// The vocabulary is the same bytes for everyone — the columns are
		// constant and the roster it reads is viewer-independent — so it is not
		// behind the door that spending an aggregation is behind.
		const res = await request.get({ path: "/v1/query/catalog" });
		expect(res.status).toBe(200);
		const body = await res.json<{ sources: { key: string }[] }>();
		expect(body.sources.map((s) => s.key)).toContain("wonder_events");
	});
});

describe("the catalog's tournament roster", () => {
	it("offers a tournament with a played match and no other", async () => {
		// TOURNAMENT_ROSTER_SQL is the filter's own predicate read the other
		// way round, which is what keeps every value the picker offers one that
		// can return a row: a tournament with no completed match carrying a
		// game is a value that selects nothing.
		const played = await makeTournament({ name: "Roster Played Open" });
		await makeTournament({ name: "Roster Empty Open" });

		const game = await env.SHARE_DB.prepare(
			`SELECT game_id FROM games LIMIT 1`,
		).first<{ game_id: string }>();
		expect(game?.game_id).toBeTruthy();

		await env.SHARE_DB.prepare(
			`INSERT INTO tournament_rounds
			   (round_id, tournament_id, phase, round_number, status)
			 VALUES ('roster-r1', ?, 'swiss', 1, 'complete')`,
		)
			.bind(played.tournamentId)
			.run();
		await env.SHARE_DB.prepare(
			`INSERT INTO tournament_matches
			   (match_id, round_id, slot_a_id, status, game_id)
			 VALUES ('roster-m1', 'roster-r1', ?, 'complete', ?)`,
		)
			.bind(played.slotsByDivision.A[0].slotId, game?.game_id)
			.run();

		const res = await request.get({ path: "/v1/query/catalog" });
		expect(res.status).toBe(200);
		const body = await res.json<{
			rosters: Record<string, { value: string; label: string }[]>;
			sources: {
				key: string;
				filters: { key: string; vocabulary?: string }[];
			}[];
		}>();

		expect(body.rosters.tournament).toEqual([
			{ value: played.tournamentId, label: "Roster Played Open" },
		]);

		// And the filter names the roster, or the builder has one it never
		// looks for.
		const games = body.sources.find((s) => s.key === "games");
		const filter = games?.filters.find((f) => f.key === "tournament");
		expect(filter?.vocabulary).toBe("tournament");
	});
});

describe("the catalog's player roster", () => {
	it("offers the accounts a seat resolves to and no other", async () => {
		// PLAYER_ROSTER_SQL is the identity filter's own predicate read the
		// other way round, the way the tournament roster is: an account no
		// public seat resolves to is a value that selects nothing. Both of the
		// fixture's players are in it — each claimed a seat in their own upload
		// — and an account that has uploaded nothing is not.
		const stranger = await makeUser({ displayName: "Stranger" });

		const res = await request.get({ path: "/v1/query/catalog" });
		expect(res.status).toBe(200);
		const body = await res.json<{
			rosters: Record<
				string,
				{ value: string; label: string; icon?: string }[]
			>;
			sources: {
				key: string;
				filters: { key: string; vocabulary?: string }[];
			}[];
		}>();

		expect(
			body.rosters.player.map((o) => ({ value: o.value, label: o.label })),
		).toEqual([
			{ value: alice.userId, label: "Alice" },
			{ value: bob.userId, label: "Bob" },
		]);
		// Every option carries the account's avatar, which is what lets the filter
		// picker and the results table draw a player the way /players does. The
		// fixture's accounts have no avatar_hash, so these are buildAvatarUrl's
		// default-avatar arm — a URL either way, and the part of the roster the
		// client cannot build for itself.
		for (const option of body.rosters.player) {
			expect(option.icon).toMatch(
				/^https:\/\/cdn\.discordapp\.com\/embed\/avatars\/[0-5]\.png$/,
			);
		}
		expect(body.rosters.player.map((o) => o.value)).not.toContain(
			stranger.userId,
		);

		// And the filter names the roster, or the builder has one it never
		// looks for.
		const seats = body.sources.find((s) => s.key === "player_summaries");
		const filter = seats?.filters.find((f) => f.key === "player");
		expect(filter?.vocabulary).toBe("player");
	});

	it("labels an account by the alias an operator set", async () => {
		// The effective display name (displayNameSql), which is what the rest
		// of the site shows for that account — not the stored display_name the
		// roster would read off `users` alone.
		await env.SHARE_DB.prepare(`UPDATE users SET alias = ? WHERE user_id = ?`)
			.bind("Alias Of Bob", bob.userId)
			.run();
		try {
			const res = await request.get({ path: "/v1/query/catalog" });
			const body = await res.json<{
				rosters: Record<string, { value: string; label: string }[]>;
			}>();
			expect(
				body.rosters.player.find((o) => o.value === bob.userId)?.label,
			).toBe("Alias Of Bob");
		} finally {
			await env.SHARE_DB.prepare(
				`UPDATE users SET alias = NULL WHERE user_id = ?`,
			)
				.bind(bob.userId)
				.run();
		}
	});
});

describe("the rosters a selection names its values in", () => {
	it.each(["share", "f"])("reads the roster of a `%s` value", async (param) => {
		const shareOf = param === "share" ? "" : `&share=nation:in:${EGYPT}`;
		const parsed = parseSelection(
			new URLSearchParams(
				`source=player_summaries&measure=seat_share${shareOf}&${param}=player:in:${alice.userId}`,
			),
		);
		if (!parsed.ok) throw new Error(parsed.message);

		const rosters = await loadSelectionRosters(env.SHARE_DB, [
			parsed.selection,
		]);
		expect(Object.keys(rosters)).toEqual(["player"]);
		expect(rosters.player.find((o) => o.value === alice.userId)?.label).toBe(
			"Alice",
		);
	});
});

describe("a selection that isn't one", () => {
	it("names the key it refused", async () => {
		const res = await ask("source=games&measure=matches&f=secret:in:x");
		expect(res.status).toBe(400);
		const body = await res.json<{ code: string; error: string }>();
		expect(body.code).toBe("INVALID_QUERY");
		expect(body.error).toContain("secret");
	});

	it("refuses a column the catalog does not carry", async () => {
		// The allowlist is the catalog, so this is a parse failure rather than
		// a query that returns nothing.
		for (const qs of [
			"source=player_summaries&measure=matches&dim=online_id",
			"source=player_summaries&measure=matches&f=online_id:in:steam:1",
			"source=users&measure=matches",
		]) {
			expect((await ask(qs)).status, qs).toBe(400);
		}
	});
});

describe("a count declares what it counts", () => {
	it("counts one match for two uploads of it", async () => {
		const rows = await rowsOf("source=games&measure=matches");
		expect(rows).toEqual([{ value: 1 }]);
	});

	it("counts each seat of the match once", async () => {
		const rows = await rowsOf("source=player_summaries&measure=seats");
		expect(rows).toEqual([{ value: 2 }]);
	});

	it("counts one wonder for the two rows that record it", async () => {
		const rows = await rowsOf("source=wonder_events&measure=wonders_built");
		expect(rows).toEqual([{ value: 1 }]);
	});

	it("counts the winner's win once", async () => {
		const rows = await rowsOf("source=player_summaries&measure=wins");
		expect(rows).toEqual([{ value: 1 }]);
	});
});

describe("identity", () => {
	it("resolves both seats to their accounts across both uploads", async () => {
		// Alice claimed seat 0 and Bob seat 1, each in their own upload. The
		// other upload's copy of each seat carries the same online id, which
		// now names exactly one account — so four seat rows resolve to two
		// people, each with one match.
		const rows = await rowsOf(
			"source=player_summaries&dim=player&measure=matches&sort=dimension_asc",
		);
		expect(rows).toEqual([
			{ player: "Alice", player_id: alice.userId, player_slug: null, value: 1 },
			{ player: "Bob", player_id: bob.userId, player_slug: null, value: 1 },
		]);
	});

	it("drops a seat nothing resolves", async () => {
		// Every unresolved seat shares the one NULL key, so they arrive as a
		// single group that names nobody and leads the default sort. A question
		// grouped by account answers about accounts, so they are out of its
		// corpus. Modelled by seating an AI, which has no account by
		// construction.
		const res = await postMultipart({
			path: "/v1/games",
			form: await buildUploadFormData({
				winnerIndex: 0,
				humans: 1,
				aiPlayer: true,
				match: { xmlGameId: "MATCH-WITH-AI" },
			}),
			as: alice,
		});
		expect(res.status).toBe(201);

		const rows = await rowsOf(
			"source=player_summaries&dim=player&measure=seats" +
				"&f=is_human:in:0&sort=dimension_asc",
		);
		expect(rows).toEqual([]);
	});

	it("leaves the same seat in a grouping that isn't on the account", async () => {
		// Only the identity grouping drops it. The seat is still in the corpus,
		// so a question that doesn't ask who it belongs to still counts it —
		// which is what keeps the drop a property of the Player column rather
		// than of the row.
		const rows = await rowsOf(
			"source=player_summaries&dim=is_human&measure=seats&sort=dimension_asc",
		);
		expect(rows).toContainEqual({ is_human: 0, value: 1 });
	});
});

// The seat-owner and duel-opponent cases below. Each uploads its own match and
// narrows to it by game length, because this file's corpus grows across its
// cases; every length is under the 300 the average case above narrows from.
// Every seat's online id is empty unless a case sets one, so no upload here
// links an id that another case's seats would resolve through.
async function uploadSeats(
	user: TestUser,
	xmlGameId: string,
	totalTurns: number,
	uploaderIndex: number | null,
	opts: { gameMode?: string; humans?: number } = {},
): Promise<string> {
	const humans = opts.humans ?? 2;
	const res = await postMultipart({
		path: "/v1/games",
		form: await buildUploadFormData({
			winnerIndex: 0,
			uploaderIndex,
			humans,
			emptyOnlineIdSeats: Array.from({ length: humans }, (_, i) => i),
			gameMode: opts.gameMode,
			match: { xmlGameId, totalTurns },
		}),
		as: user,
	});
	expect(res.status).toBe(201);
	return (await res.json<{ game_id: string }>()).game_id;
}

async function giveSeatOnlineId(
	gameId: string,
	playerIndex: number,
	onlineId: string,
): Promise<void> {
	await env.SHARE_DB.prepare(
		`UPDATE player_summaries SET online_id = ? WHERE game_id = ? AND player_index = ?`,
	)
		.bind(onlineId, gameId, playerIndex)
		.run();
}

async function link(user: TestUser, onlineId: string): Promise<void> {
	await env.SHARE_DB.prepare(
		`INSERT INTO user_online_ids (user_id, online_id) VALUES (?, ?)`,
	)
		.bind(user.userId, onlineId)
		.run();
}

// A completed tournament match carrying `gameId`, with slot A mapped to seat 1
// and slot B to seat 0.
async function mapSeats(
	key: string,
	gameId: string,
	slotAUser: TestUser,
	slotBUser: TestUser,
): Promise<void> {
	const t = await makeTournament({ name: `Owner ${key} Open` });
	const [slotA, slotB] = t.slotsByDivision.A;
	await env.SHARE_DB.prepare(
		`INSERT INTO tournament_rounds
		   (round_id, tournament_id, phase, round_number, status)
		 VALUES (?, ?, 'swiss', 1, 'complete')`,
	)
		.bind(`${key}-r1`, t.tournamentId)
		.run();
	await env.SHARE_DB.prepare(
		`INSERT INTO tournament_matches
		   (match_id, round_id, slot_a_id, slot_b_id, status, game_id,
		    slot_a_player_index, slot_b_player_index,
		    slot_a_user_id, slot_b_user_id)
		 VALUES (?, ?, ?, ?, 'complete', ?, 1, 0, ?, ?)`,
	)
		.bind(
			`${key}-m1`,
			`${key}-r1`,
			slotA.slotId,
			slotB.slotId,
			gameId,
			slotAUser.userId,
			slotBUser.userId,
		)
		.run();
}

describe("a seat's owner", () => {
	// SEAT_OWNERS_SQL: one owner per seat of a match, from every public upload
	// of it, the uploader's claim ranked above an online id and an online id
	// above a tournament seat mapping.
	const seatsByPlayer = (
		from: number,
		to: number,
	): Promise<QueryBody["rows"]> =>
		rowsOf(
			"source=player_summaries&dim=player&measure=seats&sort=dimension_asc" +
				`&f=total_turns:gte:${from}&f=total_turns:lte:${to}`,
		);

	it("resolves a seat from another upload of its match", async () => {
		// Carol claimed seat 0 in her upload and Dave seat 1 in his. Neither
		// seat carries an online id, so in Dave's upload nothing reaches seat 0
		// but Carol's claim in the other one. Dave's upload saw more turns, so
		// it is the one an average keeps (ONE_UPLOAD_PER_MATCH_SQL), and a
		// per-upload owner would leave Carol out of the average.
		const carol = await makeUser({ displayName: "Carol" });
		const dave = await makeUser({ displayName: "Dave" });
		await uploadSeats(carol, "MATCH-OWNER-ACROSS", 200, 0);
		await uploadSeats(dave, "MATCH-OWNER-ACROSS", 210, 1);

		const rows = await rowsOf(
			"source=player_summaries&dim=player&measure=avg_turns&sort=dimension_asc" +
				"&f=total_turns:gte:200&f=total_turns:lte:210",
		);
		expect(rows).toEqual([
			{
				player: "Carol",
				player_id: carol.userId,
				player_slug: null,
				value: 210,
			},
			{ player: "Dave", player_id: dave.userId, player_slug: null, value: 210 },
		]);
	});

	it("resolves a seat two accounts claim to nobody", async () => {
		// Two uploads of one match, each claiming seat 0 for its own uploader:
		// one of them picked the wrong seat, and nothing says which.
		const erin = await makeUser({ displayName: "Erin" });
		const frank = await makeUser({ displayName: "Frank" });
		await uploadSeats(erin, "MATCH-OWNER-CONTESTED", 230, 0);
		await uploadSeats(frank, "MATCH-OWNER-CONTESTED", 230, 0);

		expect(await seatsByPlayer(225, 235)).toEqual([]);
	});

	it("ranks the uploader's claim above an online id", async () => {
		// Hana claimed seat 1. In both uploads that seat carries an id linked to
		// Ivan alone. Per upload, Hana's own upload credits her and Jo's credits
		// Ivan, which counts one seat for two people. Across uploads the claim
		// decides it.
		const hana = await makeUser({ displayName: "Hana" });
		const ivan = await makeUser({ displayName: "Ivan" });
		const jo = await makeUser({ displayName: "Jo" });
		const games = [
			await uploadSeats(hana, "MATCH-OWNER-CLAIM", 250, 1),
			await uploadSeats(jo, "MATCH-OWNER-CLAIM", 250, 0),
		];
		for (const gameId of games) {
			await giveSeatOnlineId(gameId, 1, "steam:owner-claim-seat1");
		}
		await link(ivan, "steam:owner-claim-seat1");

		expect(await seatsByPlayer(245, 255)).toEqual([
			{ player: "Hana", player_id: hana.userId, player_slug: null, value: 1 },
			{ player: "Jo", player_id: jo.userId, player_slug: null, value: 1 },
		]);
	});

	it("resolves no seat through an id that two seats of one upload carry", async () => {
		// Issue #377: the same id on both human seats of a save, which four of
		// the seven hotseat duels in test-data/saves/ carry. It names two
		// seats, so it cannot say which of them the account sat in.
		const kim = await makeUser({ displayName: "Kim" });
		const lee = await makeUser({ displayName: "Lee" });
		const gameId = await uploadSeats(kim, "MATCH-OWNER-SHARED-ID", 270, null);
		await giveSeatOnlineId(gameId, 0, "steam:owner-shared");
		await giveSeatOnlineId(gameId, 1, "steam:owner-shared");
		await link(lee, "steam:owner-shared");

		expect(await seatsByPlayer(265, 275)).toEqual([]);
	});

	it("fills a seat nothing else reaches from the tournament mapping", async () => {
		// An observer upload of a completed match, between two players with no
		// linked id: the seat mapping the match was reported with is the only
		// evidence for either seat.
		const mo = await makeUser({ displayName: "Mo" });
		const ned = await makeUser({ displayName: "Ned" });
		const gameId = await uploadSeats(alice, "MATCH-OWNER-MAPPING", 290, null);
		await mapSeats("owner-mapping", gameId, mo, ned);

		expect(await seatsByPlayer(285, 295)).toEqual([
			{ player: "Mo", player_id: mo.userId, player_slug: null, value: 1 },
			{ player: "Ned", player_id: ned.userId, player_slug: null, value: 1 },
		]);
		// Slot A sat in seat 1, which won nothing; seat 0 won.
		expect(
			await rowsOf(
				"source=player_summaries&dim=player&measure=wins&sort=dimension_asc" +
					"&f=total_turns:gte:285&f=total_turns:lte:295",
			),
		).toEqual([
			{ player: "Mo", player_id: mo.userId, player_slug: null, value: 0 },
			{ player: "Ned", player_id: ned.userId, player_slug: null, value: 1 },
		]);
	});

	it("ranks an online id above the tournament mapping", async () => {
		// The mapping names Xan for seat 0 and Wes for seat 1. Seat 0 also
		// carries an id linked to Yara, which decides that seat; the mapping
		// still fills the other.
		const wes = await makeUser({ displayName: "Wes" });
		const xan = await makeUser({ displayName: "Xan" });
		const yara = await makeUser({ displayName: "Yara" });
		const gameId = await uploadSeats(alice, "MATCH-OWNER-ID-MAP", 170, null);
		await giveSeatOnlineId(gameId, 0, "steam:owner-id-over-map");
		await link(yara, "steam:owner-id-over-map");
		await mapSeats("owner-id-map", gameId, wes, xan);

		expect(await seatsByPlayer(166, 174)).toEqual([
			{ player: "Wes", player_id: wes.userId, player_slug: null, value: 1 },
			{ player: "Yara", player_id: yara.userId, player_slug: null, value: 1 },
		]);
	});

	it("credits the mapped player, not an observer whose id is on the seat", async () => {
		// Issue #575: an observer's re-save carries the observer's own id on a
		// seat another player sat in. The tournament mapping decides the seat.
		const abe = await makeUser({ displayName: "Abe" });
		const bea = await makeUser({ displayName: "Bea" });
		const cy = await makeUser({ displayName: "Cy" });
		const gameId = await uploadSeats(cy, "MATCH-OWNER-OBSERVER-MAP", 190, null);
		await giveSeatOnlineId(gameId, 1, "steam:owner-observer-map");
		await link(cy, "steam:owner-observer-map");
		await mapSeats("owner-observer-map", gameId, abe, bea);

		expect(await seatsByPlayer(188, 192)).toEqual([
			{ player: "Abe", player_id: abe.userId, player_slug: null, value: 1 },
			{ player: "Bea", player_id: bea.userId, player_slug: null, value: 1 },
		]);
	});

	it("credits nobody for that seat without a tournament match", async () => {
		const dee = await makeUser({ displayName: "Dee" });
		const gameId = await uploadSeats(dee, "MATCH-OWNER-OBSERVER", 105, null);
		await giveSeatOnlineId(gameId, 1, "steam:owner-observer");
		await link(dee, "steam:owner-observer");

		expect(await seatsByPlayer(103, 107)).toEqual([]);
	});

	it("credits an uploader with the claimed seat only", async () => {
		// The claimed seat has no id, and the opponent's seat has the uploader's.
		const eli = await makeUser({ displayName: "Eli" });
		const gameId = await uploadSeats(eli, "MATCH-OWNER-SWAPPED", 110, 0);
		await giveSeatOnlineId(gameId, 1, "steam:owner-swapped");
		await link(eli, "steam:owner-swapped");

		expect(await seatsByPlayer(108, 112)).toEqual([
			{ player: "Eli", player_id: eli.userId, player_slug: null, value: 1 },
		]);
	});

	it("reads no claim from a private upload", async () => {
		// Zoe's private upload claims seat 0 of a match with a public observer
		// upload. Crediting her there would publish that she sat in it.
		const zoe = await makeUser({ displayName: "Zoe" });
		await uploadSeats(alice, "MATCH-OWNER-PRIVATE", 180, null);
		const privateId = await uploadSeats(zoe, "MATCH-OWNER-PRIVATE", 180, 0);
		// Public first, so the empty answer below is the visibility rule's.
		expect(await seatsByPlayer(176, 184)).toEqual([
			{ player: "Zoe", player_id: zoe.userId, player_slug: null, value: 1 },
		]);
		await env.SHARE_DB.prepare(
			`UPDATE games SET is_public = 0 WHERE game_id = ?`,
		)
			.bind(privateId)
			.run();

		expect(await seatsByPlayer(176, 184)).toEqual([]);
	});
});

describe("duel opponents", () => {
	// `duel_opponent`: the owner of the other seat of a two-human match that
	// any public upload records as played apart, by the rule `player` reads.
	const byPair = (from: number, to: number): Promise<QueryBody["rows"]> =>
		rowsOf(
			"source=player_summaries&dim=player,duel_opponent&measure=matches" +
				`&sort=dimension_asc&f=total_turns:gte:${from}&f=total_turns:lte:${to}`,
		);

	it("pairs each seat of a network duel with the other seat's owner", async () => {
		// Two uploads of one match that disagree on how it was played: Pat's
		// client ran it over the network and Quinn's says hotseat. A match
		// somebody played over the network is a network match, the board's rule
		// (REMOTE_XML_GAME_IDS_SQL).
		const pat = await makeUser({ displayName: "Pat" });
		const quinn = await makeUser({ displayName: "Quinn" });
		await uploadSeats(pat, "MATCH-DUEL-NETWORK", 120, 0, {
			gameMode: "NETWORK",
		});
		await uploadSeats(quinn, "MATCH-DUEL-NETWORK", 120, 1, {
			gameMode: "HOTSEAT",
		});

		expect(await byPair(115, 125)).toEqual([
			{
				player: "Pat",
				player_id: pat.userId,
				player_slug: null,
				duel_opponent: "Quinn",
				duel_opponent_id: quinn.userId,
				duel_opponent_slug: null,
				value: 1,
			},
			{
				player: "Quinn",
				player_id: quinn.userId,
				player_slug: null,
				duel_opponent: "Pat",
				duel_opponent_id: pat.userId,
				duel_opponent_slug: null,
				value: 1,
			},
		]);

		// Seat 0 won. Each player's record against the other, both ways round.
		const winsOf = (a: TestUser, b: TestUser) =>
			rowsOf(
				"source=player_summaries&measure=wins" +
					`&f=player:in:${a.userId}&f=duel_opponent:in:${b.userId}` +
					"&f=total_turns:gte:115&f=total_turns:lte:125",
			);
		expect(await winsOf(pat, quinn)).toEqual([{ value: 1 }]);
		expect(await winsOf(quinn, pat)).toEqual([{ value: 0 }]);

		// Who has beaten Quinn: the comment on #463 that names one player.
		expect(
			await rowsOf(
				"source=player_summaries&dim=player&measure=wins" +
					`&f=duel_opponent:in:${quinn.userId}&f=is_winner:in:1` +
					"&f=total_turns:gte:115&f=total_turns:lte:125",
			),
		).toEqual([
			{ player: "Pat", player_id: pat.userId, player_slug: null, value: 1 },
		]);
	});

	it("leaves a duel played at one machine out", async () => {
		// Both uploads say hotseat. The seats still have owners; neither has an
		// opponent.
		const rio = await makeUser({ displayName: "Rio" });
		const sol = await makeUser({ displayName: "Sol" });
		await uploadSeats(rio, "MATCH-DUEL-HOTSEAT", 130, 0, {
			gameMode: "HOTSEAT",
		});
		await uploadSeats(sol, "MATCH-DUEL-HOTSEAT", 130, 1, {
			gameMode: "HOTSEAT",
		});

		expect(await byPair(125, 135)).toEqual([]);
		expect(
			await rowsOf(
				"source=player_summaries&dim=player&measure=matches&sort=dimension_asc" +
					"&f=total_turns:gte:125&f=total_turns:lte:135",
			),
		).toEqual([
			{ player: "Rio", player_id: rio.userId, player_slug: null, value: 1 },
			{ player: "Sol", player_id: sol.userId, player_slug: null, value: 1 },
		]);
	});

	it("gives a seat in a three-human match no opponent", async () => {
		// A free-for-all has no one other seat to name.
		const tam = await makeUser({ displayName: "Tam" });
		await uploadSeats(tam, "MATCH-DUEL-FFA", 140, 0, {
			gameMode: "NETWORK",
			humans: 3,
		});
		expect(
			await rowsOf(
				"source=player_summaries&dim=duel_opponent&measure=seats" +
					"&f=total_turns:gte:135&f=total_turns:lte:145",
			),
		).toEqual([]);
	});

	it("never makes a player their own opponent", async () => {
		// Uma claimed seat 0 in one upload and seat 1 in another, so both seats
		// of the match resolve to her.
		const uma = await makeUser({ displayName: "Uma" });
		await uploadSeats(uma, "MATCH-DUEL-SELF", 150, 0, { gameMode: "NETWORK" });
		await uploadSeats(uma, "MATCH-DUEL-SELF", 150, 1, { gameMode: "NETWORK" });

		expect(await byPair(145, 155)).toEqual([]);
	});

	it("names the opponent of a seat that has no owner of its own", async () => {
		// Vic claimed seat 0 and nothing reaches seat 1. Seat 1 still faced Vic;
		// seat 0 faced nobody Per-Ankh knows.
		const vic = await makeUser({ displayName: "Vic" });
		await uploadSeats(vic, "MATCH-DUEL-UNOWNED", 160, 0, {
			gameMode: "PLAY_BY_CLOUD",
		});

		expect(
			await rowsOf(
				"source=player_summaries&dim=duel_opponent&measure=seats" +
					"&f=total_turns:gte:155&f=total_turns:lte:165",
			),
		).toEqual([
			{
				duel_opponent: "Vic",
				duel_opponent_id: vic.userId,
				duel_opponent_slug: null,
				value: 1,
			},
		]);
	});
});

describe("the issue's acceptance questions", () => {
	it("Q1 — which players built the Pyramids", async () => {
		const rows = await rowsOf(
			`source=wonder_events&dim=player&measure=matches&f=wonder:in:${PYRAMIDS}`,
		);
		expect(rows).toEqual([
			{ player: "Alice", player_id: alice.userId, player_slug: null, value: 1 },
		]);
	});

	it("Q1 — narrowed to a tournament nobody's game is in", async () => {
		// The tournament filter is a subquery over completed matches; an id
		// with no matches selects nothing rather than everything.
		const rows = await rowsOf(
			`source=wonder_events&dim=player&measure=matches` +
				`&f=wonder:in:${PYRAMIDS}&f=tournament:in:${"t".repeat(21)}`,
		);
		expect(rows).toEqual([]);
	});

	it("Q2 — how often a player played a nation with a Schemer ruler", async () => {
		const rows = await rowsOf(
			"source=player_summaries&dim=player&measure=matches" +
				`&f=nation:in:${EGYPT}&f=starting_archetype:in:${SCHEMER}`,
		);
		// One, not two: the count the issue names as inflated by exactly this
		// double upload.
		expect(rows).toEqual([
			{ player: "Alice", player_id: alice.userId, player_slug: null, value: 1 },
		]);
	});

	it("Q3 — who built the most ballistae", async () => {
		// The question phase two exists for. Alice trained 7 and Bob 3, and
		// both uploads of the match carry both seats' rows — so the sum over
		// the raw rows is 14 and 6, and the answer is the one the players
		// played.
		const rows = await rowsOf(
			`source=player_units_produced&dim=player&measure=units_produced` +
				`&f=unit:in:${BALLISTA}`,
		);
		expect(rows).toEqual([
			{ player: "Alice", player_id: alice.userId, player_slug: null, value: 7 },
			{ player: "Bob", player_id: bob.userId, player_slug: null, value: 3 },
		]);
	});

	it("Q3 — grouped by the unit instead of the player", async () => {
		// The other way round, which is what the `unit` dimension is for: the
		// ten ballistae of the match, once.
		const rows = await rowsOf(
			"source=player_units_produced&dim=unit&measure=units_produced",
		);
		expect(rows).toEqual([{ unit: BALLISTA, value: 10 }]);
	});
});

describe("the response", () => {
	it("echoes the canonical spelling of the question", async () => {
		const res = await ask(
			"limit=50&measure=matches&source=player_summaries&dim=nation",
		);
		const body = await res.json<QueryBody>();
		// Params in the catalog's order, the default row cap dropped.
		expect(body.selection).toBe(
			"source=player_summaries&dim=nation&measure=matches",
		);
	});

	it("says which column is which", async () => {
		const res = await ask("source=player_summaries&dim=nation&measure=matches");
		const body = await res.json<QueryBody>();
		expect(body.columns).toEqual([
			{ key: "nation", label: "Nation", role: "dimension", type: "enum" },
			{ key: "value", label: "Matches", role: "measure", type: "number" },
		]);
		expect(body.measure.unit).toBe("match");
	});

	it("bounds the answer by the row cap", async () => {
		// The statement reads one row past the cap, and that row must not reach
		// the answer.
		const full = await ask("source=player_summaries&dim=nation&measure=seats");
		expect((await full.json<QueryBody>()).rows.length).toBeGreaterThan(1);

		const capped = await ask(
			"source=player_summaries&dim=nation&measure=seats&limit=1",
		);
		const body = await capped.json<QueryBody>();
		expect(body.rows).toHaveLength(1);
		expect(body.row_count).toBe(1);
	});

	it("is storable by a shared cache, with no browser cache", async () => {
		// The selection is entirely in the query string, which is the cache
		// key — the reason canonicalSelection exists.
		const res = await ask("source=games&measure=matches");
		expect(res.headers.get("Cache-Control")).toBe(
			"public, max-age=0, s-maxage=60",
		);
	});
});

describe("an average declares what it averages", () => {
	it("averages one upload of a match, the one that saw more turns", async () => {
		// The fixture above is two uploads of one finished save, which weigh
		// the same and so hide the defect in the mean. This is the other shape
		// the corpus holds: one match uploaded at two points, 300 turns in and
		// 320 turns in. Averaging the rows gives 310, a game length neither
		// player played and no save records.
		for (const [user, seat, totalTurns] of [
			[alice, 0, 300],
			[bob, 1, 320],
		] as const) {
			const res = await postMultipart({
				path: "/v1/games",
				form: await buildUploadFormData({
					winnerIndex: 0,
					uploaderIndex: seat,
					match: { xmlGameId: "MATCH-TWO-POINTS", totalTurns },
				}),
				as: user,
			});
			expect(res.status).toBe(201);
		}

		// Narrowed to this match: every other fixture is a 100-turn save.
		const long = "f=total_turns:gte:300";
		expect(await rowsOf(`source=games&measure=avg_turns&${long}`)).toEqual([
			{ value: 320 },
		]);
		// The count beside it already deduped, and still does.
		expect(await rowsOf(`source=games&measure=matches&${long}`)).toEqual([
			{ value: 1 },
		]);
	});

	it("says a match is what it averaged over", async () => {
		const res = await ask("source=games&measure=avg_turns");
		const body = await res.json<QueryBody>();
		expect(body.measure.unit).toBe("match");
	});
});

describe("turn order questions", () => {
	// Issue #390's cross-cuts: win rate by who moved first, narrowed to a
	// tournament's playoff matches. Each case uploads its own match and
	// narrows to it by game length, because this file's corpus grows across
	// its cases. A duel with no team data ranks its seats by player index, so
	// seat 0 moved first. `teams` gives one team per seat, and a seat per
	// human; without it the match is a duel.
	async function uploadMatch(
		xmlGameId: string,
		totalTurns: number,
		teams?: readonly number[],
	) {
		const res = await postMultipart({
			path: "/v1/games",
			form: await buildUploadFormData({
				// Seat 1 wins, so the answer can't be the fixture's default of
				// seat 0 winning.
				winnerIndex: 1,
				match: { xmlGameId, totalTurns },
				...(teams
					? { humans: teams.length, teams, parserVersion: "2.31.0" }
					: {}),
			}),
			as: alice,
		});
		expect(res.status).toBe(201);
		return (await res.json<{ game_id: string }>()).game_id;
	}

	it("groups seats by where they sat in the turn order", async () => {
		await uploadMatch("MATCH-TURN-ORDER", 410);
		const rows = await rowsOf(
			"source=player_summaries&dim=turn_order&measure=wins" +
				"&f=total_turns:gte:400&f=total_turns:lte:420",
		);
		expect(rows).toEqual([
			{ turn_order: "last", value: 1 },
			{ turn_order: "first", value: 0 },
		]);
	});

	it("answers a win rate by turn order as a percentage", async () => {
		await uploadMatch("MATCH-TURN-ORDER-RATE", 470);
		const rows = await rowsOf(
			"source=player_summaries&dim=turn_order&measure=win_rate" +
				"&f=total_turns:gte:465&f=total_turns:lte:475",
		);
		expect(rows).toEqual([
			{ turn_order: "last", value: 100, value_denominator: 1 },
			{ turn_order: "first", value: 0, value_denominator: 1 },
		]);
	});

	it("puts an FFA's middle seat between its first and last", async () => {
		// Three seats on three teams is not a team game, so the seats move in
		// index order and seat 1, the winner, moved between the other two.
		await uploadMatch("MATCH-TURN-ORDER-FFA", 450, [0, 1, 2]);
		const rows = await rowsOf(
			"source=player_summaries&dim=turn_order&measure=wins" +
				"&f=game_mode:in:ffa&f=total_turns:gte:445&f=total_turns:lte:455",
		);
		expect(rows).toEqual([
			{ turn_order: "between", value: 1 },
			{ turn_order: "first", value: 0 },
			{ turn_order: "last", value: 0 },
		]);
	});

	it("narrows to the games of one tournament phase", async () => {
		const gameId = await uploadMatch("MATCH-PLAYOFF", 430);
		const t = await makeTournament({ name: "Phase Filter Open" });
		await env.SHARE_DB.prepare(
			`INSERT INTO tournament_rounds
			   (round_id, tournament_id, phase, round_number, status)
			 VALUES ('phase-r1', ?, 'championship', 1, 'complete')`,
		)
			.bind(t.tournamentId)
			.run();
		await env.SHARE_DB.prepare(
			`INSERT INTO tournament_matches
			   (match_id, round_id, slot_a_id, status, game_id)
			 VALUES ('phase-m1', 'phase-r1', ?, 'complete', ?)`,
		)
			.bind(t.slotsByDivision.A[0].slotId, gameId)
			.run();

		const thisMatch = "&f=total_turns:gte:425&f=total_turns:lte:435";
		expect(
			await rowsOf(
				"source=games&measure=matches&f=tournament_phase:in:championship" +
					thisMatch,
			),
		).toEqual([{ value: 1 }]);
		expect(
			await rowsOf(
				"source=games&measure=matches&f=tournament_phase:in:swiss" + thisMatch,
			),
		).toEqual([{ value: 0 }]);
	});
});

describe("the game behind the shortest and the longest game", () => {
	// Each case uploads its own matches in a length range no other case uses,
	// and narrows to that range.
	async function upload(
		user: TestUser,
		xmlGameId: string,
		totalTurns: number,
		saveDate?: string,
		seat: 0 | 1 = 0,
	): Promise<string> {
		const res = await postMultipart({
			path: "/v1/games",
			form: await buildUploadFormData({
				winnerIndex: 0,
				uploaderIndex: seat,
				emptyOnlineIdSeats: [0, 1],
				saveDate,
				match: { xmlGameId, totalTurns },
			}),
			as: user,
		});
		expect(res.status).toBe(201);
		return (await res.json<{ game_id: string }>()).game_id;
	}
	const between = (from: number, to: number): string =>
		`&f=total_turns:gte:${from}&f=total_turns:lte:${to}`;

	it("names it on an ungrouped answer, from every source", async () => {
		const short = await upload(alice, "MATCH-RECORD-SHORT", 510);
		const long = await upload(alice, "MATCH-RECORD-LONG", 520);
		// The fixture stores no per-turn rows, so each game gets four here: two
		// turns of both seats.
		for (const id of [short, long]) {
			await env.SHARE_DB.prepare(
				`INSERT INTO game_player_turn (game_id, player_index, turn)
				 VALUES (?1, 0, 1), (?1, 1, 1), (?1, 0, 2), (?1, 1, 2)`,
			)
				.bind(id)
				.run();
		}
		for (const source of ["games", "player_summaries", "game_player_turn"]) {
			const at = `source=${source}${between(505, 525)}`;
			expect(await rowsOf(`${at}&measure=min_turns`), source).toEqual([
				{ value: 510, value_game_id: short },
			]);
			expect(await rowsOf(`${at}&measure=max_turns`), source).toEqual([
				{ value: 520, value_game_id: long },
			]);
		}
	});

	it("carries the id as a key column", async () => {
		const res = await ask("source=games&measure=min_turns");
		expect((await res.json<QueryBody>()).columns.at(-1)).toEqual({
			key: "value_game_id",
			label: "Shortest game game_id",
			role: "key",
			type: "text",
		});
	});

	it("names no game when none matches", async () => {
		expect(
			await rowsOf(`source=games&measure=min_turns${between(9000, 9001)}`),
		).toEqual([{ value: null, value_game_id: null }]);
	});

	it("names each group's own game", async () => {
		const ana = await makeUser({ displayName: "Record Ana" });
		const ben = await makeUser({ displayName: "Record Ben" });
		const anaShort = await upload(ana, "MATCH-RECORD-ANA-1", 530);
		const anaLong = await upload(ana, "MATCH-RECORD-ANA-2", 535);
		const benShort = await upload(ben, "MATCH-RECORD-BEN-1", 532);
		const benLong = await upload(ben, "MATCH-RECORD-BEN-2", 538);

		const byPlayer = async (measure: string) =>
			(
				await rowsOf(
					`source=player_summaries&dim=player&measure=${measure}` +
						`&sort=dimension_asc${between(530, 540)}`,
				)
			).map((r) => [r.player, r.value, r.value_game_id]);
		expect(await byPlayer("min_turns")).toEqual([
			["Record Ana", 530, anaShort],
			["Record Ben", 532, benShort],
		]);
		expect(await byPlayer("max_turns")).toEqual([
			["Record Ana", 535, anaLong],
			["Record Ben", 538, benLong],
		]);
	});

	it("gives a tie to the latest save date, then to the highest id", async () => {
		// The latest is neither the first upload nor the last.
		const ids = [
			await upload(alice, "MATCH-RECORD-TIE-1", 550, "2025-03-01"),
			await upload(alice, "MATCH-RECORD-TIE-2", 550, "2025-09-01"),
			await upload(alice, "MATCH-RECORD-TIE-3", 550, "2025-06-01"),
		];
		const holders = async () => {
			const at = `source=games${between(545, 555)}`;
			return [
				(await rowsOf(`${at}&measure=min_turns`))[0].value_game_id,
				(await rowsOf(`${at}&measure=max_turns`))[0].value_game_id,
			];
		};
		expect(await holders()).toEqual([ids[1], ids[1]]);

		const setDate = (date: string | null, id: string) =>
			env.SHARE_DB.prepare("UPDATE games SET save_date = ? WHERE game_id = ?")
				.bind(date, id)
				.run();
		// A game with no save date loses to any that has one.
		await setDate(null, ids[1]);
		expect(await holders()).toEqual([ids[2], ids[2]]);

		await setDate(null, ids[0]);
		await setDate(null, ids[2]);
		const highest = [...ids].sort().at(-1);
		expect(await holders()).toEqual([highest, highest]);
	});

	it("reads two uploads of one match by each measure's own rule", async () => {
		// The match is 575 turns long, so its 570-turn upload is not the
		// shortest game.
		await upload(alice, "MATCH-RECORD-TWICE", 570, undefined, 0);
		const longer = await upload(bob, "MATCH-RECORD-TWICE", 575, undefined, 1);
		for (const measure of ["min_turns", "max_turns"]) {
			expect(
				await rowsOf(`source=games&measure=${measure}${between(565, 580)}`),
				measure,
			).toEqual([{ value: 575, value_game_id: longer }]);
		}
	});

	it("passes over a record holder that a filter or privacy excludes", async () => {
		const shortest = await upload(alice, "MATCH-RECORD-OUT-1", 590);
		const middle = await upload(alice, "MATCH-RECORD-OUT-2", 595);
		const longest = await upload(alice, "MATCH-RECORD-OUT-3", 599);
		const at = (from: number, to: number, measure: string) =>
			rowsOf(`source=games&measure=${measure}${between(from, to)}`);

		expect(await at(590, 599, "min_turns")).toEqual([
			{ value: 590, value_game_id: shortest },
		]);
		expect(await at(591, 599, "min_turns")).toEqual([
			{ value: 595, value_game_id: middle },
		]);
		expect(await at(590, 598, "max_turns")).toEqual([
			{ value: 595, value_game_id: middle },
		]);

		await env.SHARE_DB.prepare(
			"UPDATE games SET is_public = 0 WHERE game_id IN (?, ?)",
		)
			.bind(shortest, longest)
			.run();
		for (const measure of ["min_turns", "max_turns"]) {
			expect(await at(590, 599, measure), measure).toEqual([
				{ value: 595, value_game_id: middle },
			]);
		}
	});
});

describe("what a player did in the match", () => {
	const SAIL = "TECH_LATEEN_SAIL";
	const POLICY = "TECH_FISCAL_POLICY";
	const RANGE = "&f=total_turns:gte:610&f=total_turns:lte:620";

	it("tests one player's whole list", async () => {
		// In the first match Egypt has both techs. In the second, each player has
		// one of them.
		for (const [xmlGameId, totalTurns, secondSeat] of [
			["MATCH-LIST-ONE", 611, 0],
			["MATCH-LIST-TWO", 612, 1],
		] as const) {
			const res = await postMultipart({
				path: "/v1/games",
				form: await buildUploadFormData({
					winnerIndex: 0,
					uploaderIndex: 0,
					match: { xmlGameId, totalTurns },
					techs: [
						{ player: 0, tech: SAIL, turn: 20 },
						{ player: secondSeat, tech: POLICY, turn: 30 },
					],
				}),
				as: alice,
			});
			expect(res.status).toBe(201);
		}
		const seats = async (filter: string) =>
			(
				await rowsOf(
					`source=player_summaries&dim=nation&measure=seats&sort=dimension_asc&f=${filter}${RANGE}`,
				)
			).map((r) => [r.nation, r.value]);

		expect(await seats(`researched_tech:all:${SAIL},${POLICY}`)).toEqual([
			[EGYPT, 1],
		]);
		expect(await seats(`researched_tech:in:${SAIL},${POLICY}`)).toEqual([
			[EGYPT, 2],
			["NATION_ROME", 1],
		]);
		expect(await seats(`researched_tech:not_in:${SAIL},${POLICY}`)).toEqual([
			["NATION_ROME", 1],
		]);
	});
});

describe("players who never adopted a law", () => {
	it("leaves out a game whose save records no laws", async () => {
		for (const [xmlGameId, totalTurns, laws] of [
			["MATCH-LAWS-ONE", 641, [{ player: 0, law: "LAW_SLAVERY", turn: 20 }]],
			["MATCH-LAWS-TWO", 642, []],
		] as const) {
			const res = await postMultipart({
				path: "/v1/games",
				form: await buildUploadFormData({
					winnerIndex: 0,
					uploaderIndex: 0,
					match: { xmlGameId, totalTurns },
					laws,
				}),
				as: alice,
			});
			expect(res.status).toBe(201);
		}
		expect(
			await rowsOf(
				"source=player_summaries&dim=nation&measure=seats&f=adopted_law:not_in:LAW_SLAVERY" +
					"&f=total_turns:gte:641&f=total_turns:lte:642",
			),
		).toEqual([{ nation: "NATION_ROME", value: 1 }]);
	});
});

describe("shares", () => {
	const RANGE = "f=total_turns:gte:661&f=total_turns:lte:664";

	it("answers the share, its denominator and the share of the total", async () => {
		// Egypt wins three matches of four. The first is uploaded twice.
		for (const [user, uploaderIndex, totalTurns, winnerIndex] of [
			[alice, 0, 661, 0],
			[bob, 1, 661, 0],
			[alice, 0, 662, 0],
			[alice, 0, 663, 0],
			[alice, 0, 664, 1],
		] as const) {
			const res = await postMultipart({
				path: "/v1/games",
				form: await buildUploadFormData({
					winnerIndex,
					uploaderIndex,
					match: { xmlGameId: `MATCH-SHARE-${totalTurns}`, totalTurns },
				}),
				as: user,
			});
			expect(res.status).toBe(201);
		}
		// One Egypt seat has Landowners, one Egypt seat records no families, and
		// every other seat has Sages.
		const setFamilies = (value: string | null, where: string) =>
			env.SHARE_DB.prepare(
				`UPDATE player_summaries SET family_classes = ? WHERE ${where}`,
			)
				.bind(value)
				.run();
		const inMatches = (list: string) =>
			`game_id IN (SELECT game_id FROM games WHERE total_turns IN (${list}))`;
		await setFamilies('["FAMILYCLASS_SAGES"]', inMatches("661, 662, 663, 664"));
		await setFamilies(
			'["FAMILYCLASS_SAGES","FAMILYCLASS_LANDOWNERS"]',
			`${inMatches("662")} AND player_index = 0`,
		);
		await setFamilies(null, `${inMatches("663")} AND player_index = 0`);

		const share = (condition: string) =>
			rowsOf(
				`source=player_summaries&dim=nation&measure=seat_share&share=${condition}&f=nation:in:${EGYPT}&${RANGE}`,
			);
		expect(await share("families:in:FAMILYCLASS_LANDOWNERS")).toEqual([
			{ nation: EGYPT, value: 25, value_denominator: 4 },
		]);
		expect(await share("families:not_in:FAMILYCLASS_LANDOWNERS")).toEqual([
			{ nation: EGYPT, value: 50, value_denominator: 4 },
		]);
		expect(
			await rowsOf(
				`source=games&measure=match_share&share=winner_nation:in:${EGYPT}&${RANGE}`,
			),
		).toEqual([{ value: 75, value_denominator: 4 }]);

		// The total covers the row that the cap leaves out.
		expect(
			await rowsOf(
				`source=player_summaries&dim=nation&measure=wins&of_total=1&limit=1&${RANGE}`,
			),
		).toEqual([{ nation: EGYPT, value: 3, value_total_share: 75 }]);
	});
});

describe("a list of games", () => {
	const RANGE = "&f=total_turns:gte:630&f=total_turns:lte:640";
	const LIST = `source=games&dim=game&measure=matches${RANGE}`;

	it("is one row per match, newest save first, and says when it is cut off", async () => {
		const upload = async (
			user: TestUser,
			uploaderIndex: 0 | 1,
			xmlGameId: string,
			totalTurns: number,
			saveDate: string,
		): Promise<string> => {
			const res = await postMultipart({
				path: "/v1/games",
				form: await buildUploadFormData({
					winnerIndex: 0,
					uploaderIndex,
					saveDate,
					match: { xmlGameId, totalTurns },
				}),
				as: user,
			});
			expect(res.status).toBe(201);
			return (await res.json<{ game_id: string }>()).game_id;
		};
		const older = await upload(alice, 0, "MATCH-GAMES-1", 631, "2025-03-01");
		// Uploaded by both players. The row is the upload that saw more turns.
		await upload(alice, 0, "MATCH-GAMES-2", 632, "2025-09-02");
		const newest = await upload(bob, 1, "MATCH-GAMES-2", 633, "2025-09-01");
		const middle = await upload(alice, 0, "MATCH-GAMES-3", 634, "2025-06-01");
		await env.SHARE_DB.prepare(
			"UPDATE games SET display_name = 'Renamed' WHERE game_id = ?",
		)
			.bind(newest)
			.run();

		const list = async (extra = "") => {
			const res = await ask(`${LIST}${extra}`);
			expect(res.status).toBe(200);
			return res.json<QueryBody & { truncated: boolean }>();
		};
		const whole = await list("&limit=3");
		expect(whole.rows.map((r) => r.game_id)).toEqual([newest, middle, older]);
		expect(whole.rows[0]).toMatchObject({
			game: "Renamed",
			game_display_name: "Renamed",
			game_total_turns: 633,
			game_save_date: "2025-09-01",
			value: 1,
		});
		expect(whole.truncated).toBe(false);

		const cut = await list("&limit=2");
		expect(cut.rows.map((r) => r.game_id)).toEqual([newest, middle]);
		expect(cut).toMatchObject({ row_count: 2, truncated: true });
	});

	it("sorts by the title the reader sees", async () => {
		const ids: string[] = [];
		for (const totalTurns of [651, 652, 653, 654, 655, 656]) {
			const res = await postMultipart({
				path: "/v1/games",
				form: await buildUploadFormData({
					winnerIndex: 0,
					uploaderIndex: 0,
					match: { xmlGameId: `MATCH-TITLE-${totalTurns}`, totalTurns },
				}),
				as: alice,
			});
			expect(res.status).toBe(201);
			ids.push((await res.json<{ game_id: string }>()).game_id);
		}
		const names: [string | null, string | null, string | null][] = [
			["Hello", "", null],
			[null, "", "NATION_HITTITE"],
			[null, "Game12", "NATION_ROME"],
			[null, "Game12 rematch", "NATION_ROME"],
			// No seat claimed, so the title takes the first human's nation.
			[null, "", null],
			["iron", "", null],
		];
		for (const [i, [display, name, nation]] of names.entries()) {
			await env.SHARE_DB.prepare(
				"UPDATE games SET display_name = ?, game_name = ?, user_nation = ? WHERE game_id = ?",
			)
				.bind(display, name, nation, ids[i])
				.run();
		}
		const rows = await rowsOf(
			"source=games&dim=game&measure=matches&sort=dimension_asc&f=total_turns:gte:651&f=total_turns:lte:656",
		);
		expect(rows.map((r) => r.game)).toEqual([
			"Egypt - 655 turns",
			"Game12 rematch",
			"Hatti - 652 turns",
			"Hello",
			"iron",
			"Rome - 653 turns",
		]);
		// The site builds the title from the key columns.
		const column = { key: "game", type: "game" } as const;
		expect(rows.map((r) => cellLabel(r, column, null, ""))).toEqual(
			rows.map((r) => r.game),
		);
	});
});

describe("the corpus", () => {
	it("is public games only", async () => {
		await env.SHARE_DB.prepare("UPDATE games SET is_public = 0").run();
		const rows = await rowsOf("source=games&measure=matches");
		expect(rows).toEqual([{ value: 0 }]);
		await env.SHARE_DB.prepare("UPDATE games SET is_public = 1").run();
	});
});
