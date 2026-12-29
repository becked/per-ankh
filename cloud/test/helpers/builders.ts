// Test data builders. Tests read at a glance because builders absorb setup
// noise. Composable, strongly typed, no `any`.
//
// Builders use real handler calls (via SELF.fetch) where possible — direct
// SQL would silently drift from production behavior. The exceptions are:
//   1. Tournament creation: no API endpoint (CLI-only). Direct INSERT
//      mirrors scripts/admin/commands/tournament.ts.
//   2. Slot claiming: no test-friendly endpoint (real flow is OAuth
//      first-login matching). Direct UPDATE on user_id.
//
// Session seeding mirrors createSession in cloud/src/session.ts.

import { env } from "cloudflare:test";
import { nanoid } from "nanoid";
import { sessionKey } from "../../src/session";
import type {
	MatchRow,
	RoundRow,
	SlotRow,
	TournamentRow,
} from "../../src/tournament/data";
import { SITE_ADMIN_DISCORD_ID } from "./admin-identity";
import { expectOk } from "./assertions";
import { request } from "./requests";

const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30; // 30 days, matches session.ts

// ---------------------------------------------------------------------------
// Users
// ---------------------------------------------------------------------------

export interface TestUser {
	readonly userId: string;
	readonly discordId: string;
	readonly discordUsername: string;
	readonly displayName: string;
	readonly sessionToken: string;
}

let discordIdCounter = 1_000_000_000_000_000_000n;

export async function makeUser(opts?: {
	discordUsername?: string;
	// users.discord_id. Defaults to the generated counter; set it only to
	// claim an identity the Worker treats specially — see makeSiteAdmin.
	discordId?: string;
	// users.display_name. Defaults to a value derived from — but distinct
	// from — the handle, so an assertion (or handler) reading the wrong
	// field fails loudly. Tournament labels are display names site-wide;
	// the handle is storage-level only.
	displayName?: string;
	// users.alias — the operator-set override that replaces display_name in
	// every API response (COALESCE at read time, cloud/src/identity.ts).
	// Omitted → NULL, which is "no override", so the default user is
	// unchanged.
	alias?: string;
	// users.slug — the profile URL served at /u/<slug>. Omitted → NULL, so the
	// default row is unchanged and stands for a user whose display name yielded
	// no slug. Set it to seed a user who already holds one, the way a first
	// login derives it — slug_changed_at stays NULL either way, so a seeded
	// slug behaves like a derived one and the rename cooldown is unspent
	// (deriving and setting through the endpoints are those flows' own tests).
	slug?: string;
	// Skip the default tournament_beta_users seed. Beta now only gates
	// tournament *creation*; the default is "allowlisted" so created users
	// can create tournaments. Tests of the create gate opt out.
	omitBeta?: boolean;
}): Promise<TestUser> {
	const userId = nanoid(21);
	// Snowflake-looking but deterministic-enough for test debugging.
	const discordId = opts?.discordId ?? String(discordIdCounter++);
	const discordUsername =
		opts?.discordUsername ?? `user-${nanoid(8).toLowerCase()}`;
	const displayName = opts?.displayName ?? `Display ${discordUsername}`;

	await env.SHARE_DB.prepare(
		`INSERT INTO users (user_id, discord_id, display_name, discord_username, alias, slug) VALUES (?, ?, ?, ?, ?, ?)`,
	)
		.bind(
			userId,
			discordId,
			displayName,
			discordUsername,
			opts?.alias ?? null,
			opts?.slug ?? null,
		)
		.run();

	const sessionToken = nanoid(32);
	await env.SESSIONS_KV.put(
		sessionKey(sessionToken),
		JSON.stringify({ user_id: userId, discord_username: discordUsername }),
		{ expirationTtl: SESSION_TTL_SECONDS },
	);

	const user = {
		userId,
		discordId,
		discordUsername,
		displayName,
		sessionToken,
	};
	if (!opts?.omitBeta) {
		await seedBetaUser(user);
	}
	return user;
}

// A user the Worker recognizes as the site admin, for the /v1/admin/*
// endpoints (which 404 for everyone else). One per test file at most — a
// second call collides on users.discord_id.
export async function makeSiteAdmin(opts?: {
	discordUsername?: string;
}): Promise<TestUser> {
	return makeUser({
		discordUsername: opts?.discordUsername ?? "site-admin",
		discordId: SITE_ADMIN_DISCORD_ID,
	});
}

// Accept the screenshot and article terms, which every upload and publish
// requires (cloud/src/terms.ts).
export async function acceptTerms(user: TestUser): Promise<void> {
	await expectOk(
		await request.post({
			path: "/v1/users/me/terms",
			as: user,
			body: { accepted: true },
		}),
	);
}

// Link an online id to an account, as claiming a seat that carries it does
// (captureOnlineIds, cloud/src/online-ids.ts). Direct INSERT, so a test can set
// up a link without the upload behind it.
export async function linkOnlineId(
	user: TestUser,
	onlineId: string,
): Promise<void> {
	await env.SHARE_DB.prepare(
		`INSERT INTO user_online_ids (user_id, online_id) VALUES (?, ?)`,
	)
		.bind(user.userId, onlineId)
		.run();
}

// Insert a tournament_beta_users row for the user. The allowlist now gates
// only tournament creation (see handleCreateTournament); reads, signup, and
// admin actions don't require it. `makeUser` seeds it by default so created
// users can create tournaments; tests of the create gate opt out via
// `omitBeta: true`.
export async function seedBetaUser(user: TestUser): Promise<void> {
	await env.SHARE_DB.prepare(
		`INSERT INTO tournament_beta_users (discord_id, user_id) VALUES (?, ?)
		 ON CONFLICT(discord_id) DO NOTHING`,
	)
		.bind(user.discordId, user.userId)
		.run();
}

// ---------------------------------------------------------------------------
// Tournaments
// ---------------------------------------------------------------------------

export interface TestSlot {
	readonly slotId: string;
	readonly division: "A" | "B";
	readonly swissSeed: number;
	readonly discordUsername: string;
	readonly owner: TestUser | null;
}

// "setup" — slots in place, no rounds yet (admin hasn't clicked Start).
// "swiss-round-1-generated" — admin pressed Start; Round 1 exists in_progress
//   for both divisions with all matches pending.
// "swiss-round-1-complete" — all Round 1 matches reach status='complete'. With
//   auto-advance this implicitly closes Round 1 and generates Round 2 for both
//   divisions.
export type TournamentPhase =
	"setup" | "swiss-round-1-generated" | "swiss-round-1-complete";

export interface TestTournament {
	readonly tournamentId: string;
	readonly slug: string;
	readonly admin: TestUser;
	readonly slotsByDivision: Readonly<{
		A: readonly TestSlot[];
		B: readonly TestSlot[];
	}>;
	refresh(): Promise<TournamentRow>;
	rounds(): Promise<readonly RoundRow[]>;
	matches(): Promise<readonly MatchRow[]>;
}

export interface MakeTournamentOpts {
	readonly admin?: TestUser;
	readonly slug?: string;
	readonly name?: string;
	readonly slotsPerDivision?: number; // default 4
	readonly slotOwners?: {
		readonly A?: readonly TestUser[];
		readonly B?: readonly TestUser[];
	};
	readonly allowedMaps?: readonly string[]; // default ["MAP_SEASIDE", "MAP_RIVER"]
	readonly advanceTo?: TournamentPhase; // default "setup"
	// Skip the default seedBetaUser call for the admin + slot owners (so the
	// admin can't create *new* tournaments). The tournament built here works
	// regardless, since admin actions no longer require beta.
	readonly omitBeta?: boolean;
}

export async function makeTournament(
	opts: MakeTournamentOpts = {},
): Promise<TestTournament> {
	const admin = opts.admin ?? (await makeUser());
	const tournamentId = nanoid(21);
	// nanoid's alphabet includes `_` which the slug regex rejects — strip
	// those out so generated slugs always match /^[a-z0-9][a-z0-9-]{0,63}$/.
	const slug = opts.slug ?? `t-${nanoid(8).toLowerCase().replace(/_/g, "-")}`;
	const name = opts.name ?? `Test Tournament ${slug}`;
	const slotsPerDivision = opts.slotsPerDivision ?? 4;
	const allowedMaps = opts.allowedMaps ?? ["MAP_SEASIDE", "MAP_RIVER"];
	const advanceTo: TournamentPhase = opts.advanceTo ?? "setup";

	// Beta-seed the admin + slot owners by default so they can also create
	// their own tournaments in follow-on assertions. Not required for the
	// /slots or /start calls below — those need admin, not beta.
	if (!opts.omitBeta) {
		await seedBetaUser(admin);
		for (const u of opts.slotOwners?.A ?? []) await seedBetaUser(u);
		for (const u of opts.slotOwners?.B ?? []) await seedBetaUser(u);
	}

	// 1) Direct INSERT (no API endpoint for tournament creation). Build a
	// map_pool of one instance per allowedMaps script with a deterministic id
	// so tests can reference instances if needed; options left empty.
	const mapPool = allowedMaps.map((script, i) => ({
		id: `map-${i}`,
		script,
		options: {},
	}));
	await env.SHARE_DB.prepare(
		`INSERT INTO tournaments
		   (tournament_id, slug, name, status, map_pool)
		 VALUES (?, ?, ?, 'setup', ?)`,
	)
		.bind(tournamentId, slug, name, JSON.stringify(mapPool))
		.run();
	await env.SHARE_DB.prepare(
		`INSERT INTO tournament_admins (tournament_id, user_id) VALUES (?, ?)`,
	)
		.bind(tournamentId, admin.userId)
		.run();

	// 2) Bulk-create slots via the handler.
	const ownersA = opts.slotOwners?.A ?? [];
	const ownersB = opts.slotOwners?.B ?? [];
	const slotPayload: { division: "A" | "B"; discord_username: string }[] = [];
	for (let i = 0; i < slotsPerDivision; i++) {
		slotPayload.push({
			division: "A",
			discord_username:
				ownersA[i]?.discordUsername ?? `a${i + 1}-${nanoid(6).toLowerCase()}`,
		});
		slotPayload.push({
			division: "B",
			discord_username:
				ownersB[i]?.discordUsername ?? `b${i + 1}-${nanoid(6).toLowerCase()}`,
		});
	}
	// Skip the bulk-create call entirely when slotsPerDivision: 0 — the
	// BulkCreateSlotsSchema rejects empty arrays, so we'd otherwise 400 here.
	// Lets signup tests build an empty tournament to assert seed semantics.
	if (slotPayload.length > 0) {
		await expectOk(
			await request.post({
				path: `/v1/tournaments/${tournamentId}/slots`,
				as: admin,
				body: slotPayload,
			}),
		);
	}

	// 3) Direct UPDATE to claim slots whose username matches a provided owner.
	//    Production claims happen at OAuth login; we shortcut.
	const ownerByUsername = new Map<string, TestUser>();
	for (const u of [...ownersA, ...ownersB]) {
		ownerByUsername.set(u.discordUsername, u);
	}
	if (ownerByUsername.size > 0) {
		const rows =
			(
				await env.SHARE_DB.prepare(
					`SELECT slot_id, discord_username FROM tournament_slots
				   WHERE tournament_id = ?`,
				)
					.bind(tournamentId)
					.all<{ slot_id: string; discord_username: string }>()
			).results ?? [];
		for (const row of rows) {
			const owner = ownerByUsername.get(row.discord_username);
			if (!owner) continue;
			await env.SHARE_DB.prepare(
				`UPDATE tournament_slots SET user_id = ?, discord_id = ?
				 WHERE slot_id = ?`,
			)
				.bind(owner.userId, owner.discordId, row.slot_id)
				.run();
		}
	}

	// 4) Read back slots, build TestSlot[].
	const finalRows =
		(
			await env.SHARE_DB.prepare(
				`SELECT * FROM tournament_slots
			   WHERE tournament_id = ? AND phase = 'swiss'
			   ORDER BY division, swiss_seed`,
			)
				.bind(tournamentId)
				.all<SlotRow>()
		).results ?? [];

	const slotsByDivision: { A: TestSlot[]; B: TestSlot[] } = { A: [], B: [] };
	for (const row of finalRows) {
		if (row.division !== "A" && row.division !== "B") {
			throw new Error(
				`Slot ${row.slot_id} has unexpected division ${row.division}`,
			);
		}
		if (row.swiss_seed == null) {
			throw new Error(`Slot ${row.slot_id} has null swiss_seed`);
		}
		if (row.discord_username == null) {
			throw new Error(`Slot ${row.slot_id} has null discord_username`);
		}
		slotsByDivision[row.division].push({
			slotId: row.slot_id,
			division: row.division,
			swissSeed: row.swiss_seed,
			discordUsername: row.discord_username,
			owner: row.user_id
				? (ownerByUsername.get(row.discord_username) ?? null)
				: null,
		});
	}

	const t: TestTournament = {
		tournamentId,
		slug,
		admin,
		slotsByDivision,
		refresh: () => loadTournamentRow(tournamentId),
		rounds: () => loadRoundsForTournament(tournamentId),
		matches: () => loadMatchesForTournament(tournamentId),
	};

	// 5) Advance through phases using real handlers.
	if (advanceTo === "setup") return t;

	// /start does setup → swiss + Round 1 (in_progress) for both divisions
	// atomically. The deprecated /start-swiss + per-division /rounds +
	// /rounds/:id/start trio collapsed into this single endpoint.
	await expectOk(
		await request.post({
			path: `/v1/tournaments/${tournamentId}/start`,
			as: admin,
		}),
	);
	if (advanceTo === "swiss-round-1-generated") return t;

	// Report all round-1 matches; slot_a wins for determinism. The last
	// pending match's retro-edit fires auto-advance, which closes Round 1
	// and generates Round 2 in that division.
	const round1Matches = await t.matches();
	for (const m of round1Matches) {
		if (m.status === "bye") continue;
		await expectOk(
			await request.patch({
				path: `/v1/tournaments/${tournamentId}/matches/${m.match_id}`,
				as: admin,
				body: { winner_slot_id: m.slot_a_id, status: "complete" },
			}),
		);
	}
	return t;
}

// A tournament whose Swiss is finished, so the championship transition is
// eligible. Configuration: 1 round, win threshold 1, loss threshold 1, so
// Swiss wraps after a single round. Every Swiss match is won by slot_a. With
// the default 4 slots per division that is 4 clinchers, 2 from each division.
export async function makeSwissDoneTournament(
	opts: MakeTournamentOpts = {},
): Promise<TestTournament> {
	const t = await makeTournament({ ...opts, advanceTo: "setup" });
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
		if (m.status !== "pending") continue;
		await reportMatch(t, m.match_id, m.slot_a_id);
	}
	return t;
}

// A tournament taken through a one-round Swiss into its championship, seeded
// by override_ranks from its first `qualifiers` Swiss slots (division A, then
// B, each in seed order). The bracket is the next power of two at or above
// `qualifiers`, with byes for the top seeds.
export async function makeChampionship(
	opts: MakeTournamentOpts & { readonly qualifiers: number },
): Promise<TestTournament> {
	const t = await makeSwissDoneTournament(opts);
	const seedOrder = [...t.slotsByDivision.A, ...t.slotsByDivision.B]
		.slice(0, opts.qualifiers)
		.map((s) => s.slotId);
	await expectOk(
		await request.post({
			path: `/v1/tournaments/${t.tournamentId}/transition-championship`,
			as: t.admin,
			body: { override_ranks: seedOrder },
		}),
	);
	return t;
}

// The championship match at (round, match_index), or undefined while it has
// no row.
export async function championshipMatchAt(
	t: TestTournament,
	roundNumber: number,
	matchIndex: number,
): Promise<MatchRow | undefined> {
	const round = (await t.rounds()).find(
		(r) => r.phase === "championship" && r.round_number === roundNumber,
	);
	if (!round) return undefined;
	return (await t.matches()).find(
		(m) => m.round_id === round.round_id && m.match_index === matchIndex,
	);
}

// Reports a match as complete with the given winner, through the admin
// result edit.
export async function reportMatch(
	t: TestTournament,
	matchId: string,
	winnerSlotId: string,
): Promise<void> {
	await expectOk(
		await request.patch({
			path: `/v1/tournaments/${t.tournamentId}/matches/${matchId}`,
			as: t.admin,
			body: { winner_slot_id: winnerSlotId, status: "complete" },
		}),
	);
}

// Reports the championship match at (round, match_index) as won by the
// given seat, slot_a by default. Returns the match as it was before the
// report.
export async function reportChampionshipMatch(
	t: TestTournament,
	roundNumber: number,
	matchIndex: number,
	wonBy: "a" | "b" = "a",
): Promise<MatchRow> {
	const m = (await championshipMatchAt(t, roundNumber, matchIndex))!;
	await reportMatch(t, m.match_id, wonBy === "a" ? m.slot_a_id : m.slot_b_id!);
	return m;
}

// An 8-player championship with quarterfinals 1 (seed 1 v 8) and 2 (seed 4 v
// 5) decided, so semifinal 1 exists and is pending. Quarterfinal 2 is won by
// slot_a (seed 4). By default quarterfinal 1 is won by slot_a (seed 1), who
// takes semifinal 1's seat A. When qf1WonBy is "b", slot_b (seed 8) wins it,
// and seed 4 takes seat A with seed 8 in seat B. qf1 and qf2 are the rows as
// they were before their reports.
export async function makeChampionshipAtSemifinal1(
	qf1WonBy: "a" | "b" = "a",
): Promise<{
	t: TestTournament;
	qf1: MatchRow;
	qf2: MatchRow;
	sf1: MatchRow;
}> {
	const t = await makeChampionship({ qualifiers: 8 });
	const qf1 = await reportChampionshipMatch(t, 1, 1, qf1WonBy);
	const qf2 = await reportChampionshipMatch(t, 1, 2);
	const sf1 = (await championshipMatchAt(t, 2, 1))!;
	return { t, qf1, qf2, sf1 };
}

export async function firstPendingMatchOf(
	t: TestTournament,
): Promise<MatchRow> {
	const m = (await t.matches()).find((row) => row.status === "pending");
	if (!m) throw new Error("expected a pending match in fixture tournament");
	return m;
}

// ---------------------------------------------------------------------------
// Internal row loaders (also exposed via TestTournament accessors)
// ---------------------------------------------------------------------------

async function loadTournamentRow(tournamentId: string): Promise<TournamentRow> {
	const row = await env.SHARE_DB.prepare(
		`SELECT * FROM tournaments WHERE tournament_id = ?`,
	)
		.bind(tournamentId)
		.first<TournamentRow>();
	if (!row) throw new Error(`Tournament ${tournamentId} not found`);
	return row;
}

async function loadRoundsForTournament(
	tournamentId: string,
): Promise<RoundRow[]> {
	const res = await env.SHARE_DB.prepare(
		`SELECT * FROM tournament_rounds WHERE tournament_id = ?
		 ORDER BY phase, division, round_number`,
	)
		.bind(tournamentId)
		.all<RoundRow>();
	return res.results ?? [];
}

async function loadMatchesForTournament(
	tournamentId: string,
): Promise<MatchRow[]> {
	const res = await env.SHARE_DB.prepare(
		`SELECT m.* FROM tournament_matches m
		 JOIN tournament_rounds r ON r.round_id = m.round_id
		 WHERE r.tournament_id = ?
		 ORDER BY r.phase, r.division, r.round_number, m.match_index, m.created_at`,
	)
		.bind(tournamentId)
		.all<MatchRow>();
	return res.results ?? [];
}
