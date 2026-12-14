// Pure planner for a fully-formed local test tournament.
//
// Given a few options, `planSeededTournament` simulates a tournament through
// the *same* logic the Worker uses — Swiss pairing, standings/qualification,
// championship bracket construction, and map assignment — and returns a plain
// in-memory plan (`SeedPlan`) of every row to insert. No D1, no I/O: the CLI
// writer (scripts/admin/commands/tournament.ts) turns the plan into SQL.
//
// Reusing the Worker's pure modules keeps the fixture faithful to real
// invariants (21-char IDs come from the injected id factory; bye snapshots and
// map-seed strings match the handlers byte-for-byte). The only thing this adds
// over the Worker is a deterministic outcome rule: the better seed wins every
// decided match, so the whole tournament is reproducible.

import {
	buildChampionshipRound1,
	championshipRoundMatchCount,
	readyChampionshipMatches,
} from "./bracket";
import { CANONICAL_MAP_SCRIPTS } from "./canonical-maps";
import {
	assignMap,
	assignMapsToPairings,
	indexChampionshipSlotsBySwissSlot,
	type MapAssignment,
	withSwissMapHistory,
} from "./maps";
import { type Pairing, pairSwissRound } from "./pairing";
import { createRng } from "./rng";
import { computeStandings, rankStandings } from "./standings";
import type {
	Division,
	MapPoolEntry,
	MatchRef,
	MatchStatus,
	Phase,
	SlotRef,
	TournamentConfig,
} from "./types";

// ---------------------------------------------------------------------------
// Plan shapes — one object per row, columns named to match the D1 schema. The
// writer maps these straight onto INSERT statements.
// ---------------------------------------------------------------------------

export interface SeedTournamentRow {
	tournament_id: string;
	slug: string;
	name: string;
	description: string | null;
	status: "swiss" | "championship" | "complete";
	division_a_name: string;
	division_b_name: string;
	swiss_wins_to_advance: number;
	swiss_losses_to_eliminate: number;
	swiss_max_rounds: number;
	map_pool: MapPoolEntry[];
	completed: boolean; // → completed_at = datetime('now') when true
}

// Fixture account backing a claimed slot. user_id is slug-namespaced
// (`seed-<slug>-<n>`) so re-seeding can idempotently delete prior fixture
// users without touching real (dev-login) accounts; discord_id is a fake but
// numeric snowflake — buildAvatarUrl BigInt-parses it for the default-avatar
// index, so it must stay numeric.
export interface SeedUserRow {
	user_id: string;
	discord_id: string;
	discord_username: string;
	display_name: string;
}

export interface SeedSlotRow {
	slot_id: string;
	phase: Phase;
	division: Division | null;
	swiss_seed: number | null;
	championship_seed: number | null;
	discord_username: string;
	// Claim state. Most fixture slots are claimed by a SeedUserRow so the UI
	// exercises the display-name path (users.display_name); the last seed per
	// division stays unclaimed to exercise the stored-name fallback.
	discord_id: string | null;
	user_id: string | null;
	// Championship slots: the Swiss slot seeded into this one (migration 0065).
	source_slot_id: string | null;
}

export interface SeedRoundRow {
	round_id: string;
	phase: Phase;
	division: Division | null;
	round_number: number;
	status: "in_progress" | "complete"; // generated rounds are never 'pending' here
}

export interface SeedMatchRow {
	match_id: string;
	round_id: string;
	slot_a_id: string;
	slot_b_id: string | null;
	map_pool_id: string | null;
	map_script: string | null;
	pick_order_winner_slot_id: string | null;
	status: MatchStatus;
	winner_slot_id: string | null;
	match_index: number;
	// Persisted global "Match N" (migration 0030). Assigned by a final pass in
	// the planner in canonical phase→round→division→index order — dense and
	// append-only, byes left null — mirroring what the Worker's round-generation
	// builders and the 0030 backfill produce.
	match_number: number | null;
	slot_a_username: string | null;
	slot_b_username: string | null;
	// Occupant user_id snapshots (migration 0024), set alongside the username
	// snapshots on decided matches. Null for unclaimed occupants — the read
	// path then falls back to the username snapshot, same as production.
	slot_a_user_id: string | null;
	slot_b_user_id: string | null;
	// → prediction_lock_at an hour before the seed runs. Set only on a pending
	// match, so its picks are closed while it is still unplayed.
	prediction_locked: boolean;
}

// A match pick (migration 0066). The seat columns record who sat in each seat
// when the pick was made.
export interface SeedPredictionRow {
	match_id: string;
	user_id: string;
	picked_slot_id: string;
	slot_a_user_id: string | null;
	slot_a_username: string | null;
	slot_b_user_id: string | null;
	slot_b_username: string | null;
}

export interface SeedChampionPredictionRow {
	user_id: string;
	picked_slot_id: string;
	picked_user_id: string | null;
	picked_username: string;
}

export interface SeedPlan {
	tournament: SeedTournamentRow;
	users: SeedUserRow[];
	slots: SeedSlotRow[];
	rounds: SeedRoundRow[];
	matches: SeedMatchRow[];
	predictions: SeedPredictionRow[];
	championPredictions: SeedChampionPredictionRow[];
	// Summary for the CLI to print.
	summary: {
		fill: FillStage;
		swissPlayers: number;
		qualifiers: number;
		bracketSize: number;
		byeCount: number;
		predictions: number;
		championPredictions: number;
	};
}

export type FillStage =
	| "mid-swiss"
	| "swiss-done"
	| "mid-quarterfinal"
	| "mid-championship"
	| "complete";

export interface SeedOptions {
	slug: string;
	name?: string;
	playersPerDivision?: number; // default 8
	qualifiers?: number; // championship field; non-power-of-2 → byes. default 6
	fill?: FillStage; // default "mid-championship"
	// Match and champion picks by the fixture users. Needs a fill that reaches
	// the championship. default false
	predictions?: boolean;
	config?: Partial<TournamentConfig>;
	mapPool?: MapPoolEntry[]; // default: first 4 canonical scripts
}

// Human-ish display names so the bracket reads naturally. Cycled with a numeric
// suffix if a fixture needs more than this many players.
const NAMES = [
	"Athena",
	"Boreas",
	"Cyrus",
	"Darius",
	"Esarhaddon",
	"Fabius",
	"Gilgamesh",
	"Hannibal",
	"Iphicrates",
	"Jugurtha",
	"Kambyses",
	"Leonidas",
	"Masinissa",
	"Nebuchadnezzar",
	"Onesimos",
	"Pyrrhus",
	"Quintus",
	"Ramses",
	"Sargon",
	"Tiglath",
	"Ursa",
	"Vercingetorix",
	"Wulfric",
	"Xerxes",
	"Yamhad",
	"Zenobia",
	"Ashurbanipal",
	"Belshazzar",
	"Croesus",
	"Demetrios",
	"Eumenes",
	"Flaminius",
	"Gylippos",
	"Hamilcar",
	"Idrimi",
	"Jason",
];

function playerName(globalIndex: number): string {
	const base = NAMES[globalIndex % NAMES.length];
	const wrap = Math.floor(globalIndex / NAMES.length);
	return wrap === 0 ? base : `${base} ${wrap + 1}`;
}

// Discord-handle-style counterpart to playerName ("Athena" → "athena_0").
// Deliberately divergent from the display name so a label accidentally
// rendered from the stored handle instead of users.display_name is visible
// at a glance in local testing.
function playerHandle(globalIndex: number): string {
	return `${playerName(globalIndex).toLowerCase().replace(/\s+/g, "_")}_${globalIndex}`;
}

// FNV-1a 32-bit — tiny deterministic hash. It namespaces fake discord_ids per
// slug and rolls the seeded picks.
function fnv1a32(s: string): number {
	let h = 0x811c9dc5;
	for (let i = 0; i < s.length; i++) {
		h ^= s.charCodeAt(i);
		h = Math.imul(h, 0x01000193) >>> 0;
	}
	return h >>> 0;
}

// Fake-but-numeric Discord snowflake, unique per (slug, player) — 1000
// players of headroom per slug hash before adjacent slugs could collide,
// far beyond any fixture. Numeric because buildAvatarUrl BigInt-parses
// discord_id for the default-avatar index.
function seedDiscordId(slug: string, globalIndex: number): string {
	return String(
		9_000_000_000_000_000_000n +
			BigInt(fnv1a32(slug)) * 1_000n +
			BigInt(globalIndex),
	);
}

// ---------------------------------------------------------------------------
// Planner
// ---------------------------------------------------------------------------

export function planSeededTournament(
	opts: SeedOptions,
	makeId: () => string,
): SeedPlan {
	const fill: FillStage = opts.fill ?? "mid-championship";
	const playersPerDivision = opts.playersPerDivision ?? 8;
	const qualifiers = opts.qualifiers ?? 6;
	const name = opts.name ?? opts.slug;
	const config: TournamentConfig = {
		swiss_wins_to_advance: opts.config?.swiss_wins_to_advance ?? 3,
		swiss_losses_to_eliminate: opts.config?.swiss_losses_to_eliminate ?? 3,
		swiss_max_rounds: opts.config?.swiss_max_rounds ?? 5,
	};

	if (playersPerDivision < 2) {
		throw new Error(
			`playersPerDivision must be ≥ 2 (got ${playersPerDivision})`,
		);
	}
	const totalPlayers = playersPerDivision * 2;
	const reachesChampionship =
		fill === "mid-quarterfinal" ||
		fill === "mid-championship" ||
		fill === "complete";
	if (reachesChampionship) {
		if (qualifiers < 2) {
			throw new Error(`qualifiers must be ≥ 2 (got ${qualifiers})`);
		}
		if (qualifiers > totalPlayers) {
			throw new Error(
				`qualifiers (${qualifiers}) exceeds total players (${totalPlayers})`,
			);
		}
	}
	// A bracket of 4 or fewer starts at the Semifinal and has no Quarterfinal.
	if (fill === "mid-quarterfinal" && qualifiers < 5) {
		throw new Error(
			`mid-quarterfinal needs a bracket of 8 or more: qualifiers must be ≥ 5 (got ${qualifiers})`,
		);
	}
	if (opts.predictions && !reachesChampionship) {
		throw new Error(
			`predictions need a fill that reaches the championship (got ${fill})`,
		);
	}

	const mapPool: MapPoolEntry[] =
		opts.mapPool ??
		CANONICAL_MAP_SCRIPTS.slice(0, 4).map((script) => ({
			id: makeId(),
			script,
			options: {},
		}));

	const tournamentId = makeId();

	// Mutable accumulators.
	const users: SeedUserRow[] = [];
	const slots: SeedSlotRow[] = [];
	const rounds: SeedRoundRow[] = [];
	const matches: SeedMatchRow[] = [];
	// Refs for the pure algorithms — decided matches only (complete/bye). Pending
	// matches contribute nothing to records and would confuse anti-repeat.
	const refs: MatchRef[] = [];
	// slot_id → stored name (the @handle for claimed slots — what the username
	// snapshots record, mirroring production), → claiming user_id (for the
	// user-id snapshots), and → seed (swiss or championship, by phase).
	const nameBySlot = new Map<string, string>();
	const userIdBySlot = new Map<string, string | null>();
	const swissSeedBySlot = new Map<string, number>();
	const champSeedBySlot = new Map<string, number>();

	// --- Swiss slots, two divisions, seeds 1..N each ---
	// Every seed except the last per division is claimed by a fixture user
	// whose display_name differs from the handle, so the UI's display-name
	// path and the unclaimed stored-name fallback are both visible locally.
	const divisions: Division[] = ["A", "B"];
	const swissSlotsByDivision: Record<Division, SlotRef[]> = { A: [], B: [] };
	let globalIndex = 0;
	for (const division of divisions) {
		for (let seed = 1; seed <= playersPerDivision; seed++) {
			const slotId = makeId();
			const handle = playerHandle(globalIndex);
			const claimed = seed < playersPerDivision;
			let userId: string | null = null;
			let discordId: string | null = null;
			if (claimed) {
				userId = `seed-${opts.slug}-${globalIndex}`;
				discordId = seedDiscordId(opts.slug, globalIndex);
				users.push({
					user_id: userId,
					discord_id: discordId,
					discord_username: handle,
					display_name: playerName(globalIndex),
				});
			}
			slots.push({
				slot_id: slotId,
				phase: "swiss",
				division,
				swiss_seed: seed,
				championship_seed: null,
				discord_username: handle,
				discord_id: discordId,
				user_id: userId,
				source_slot_id: null,
			});
			nameBySlot.set(slotId, handle);
			userIdBySlot.set(slotId, userId);
			swissSeedBySlot.set(slotId, seed);
			swissSlotsByDivision[division].push({
				slot_id: slotId,
				phase: "swiss",
				division,
				swiss_seed: seed,
				championship_seed: null,
				withdrawn: false,
			});
			globalIndex++;
		}
	}

	// --- Simulate the Swiss phase per division ---
	// Each division's rounds are recorded; for mid-swiss we leave the last
	// generated round pending afterwards.
	const swissRoundIdsByDivision: Record<Division, string[]> = { A: [], B: [] };
	for (const division of divisions) {
		const divSlots = swissSlotsByDivision[division];
		for (
			let roundNumber = 1;
			roundNumber <= config.swiss_max_rounds;
			roundNumber++
		) {
			const pairings = pairSwissRound(divSlots, refs, roundNumber, config);
			if (pairings.length === 0) break; // everyone advanced/eliminated
			const roundId = makeId();
			swissRoundIdsByDivision[division].push(roundId);
			rounds.push({
				round_id: roundId,
				phase: "swiss",
				division,
				round_number: roundNumber,
				status: "complete",
			});
			emitDecidedRound({
				roundId,
				roundNumber,
				phase: "swiss",
				division,
				withMaps: assignMapsToPairings(
					pairings,
					mapPool,
					refs,
					`${tournamentId}|swiss|${division}|r${roundNumber}`,
				),
				seedBySlot: swissSeedBySlot,
				nameBySlot,
				userIdBySlot,
				matches,
				refs,
				makeId,
			});
		}
	}

	// For mid-swiss: undo the decision on the last generated round per division —
	// flip its real matches back to pending and the round to in_progress.
	if (fill === "mid-swiss") {
		for (const division of divisions) {
			const ids = swissRoundIdsByDivision[division];
			if (ids.length === 0) continue;
			const lastRoundId = ids[ids.length - 1];
			makeRoundPending(lastRoundId, rounds, matches, refs);
		}
	}

	const tournamentStatus: SeedTournamentRow["status"] = reachesChampionship
		? fill === "complete"
			? "complete"
			: "championship"
		: "swiss";

	// --- Championship phase ---
	let bracketSize = 0;
	let byeCount = 0;
	if (reachesChampionship) {
		// Qualifier selection: combined ranking across both divisions, take top N
		// (mirrors the real transition's override_ranks path).
		const allSwissRefs = refs.filter((r) => r.phase === "swiss");
		const allSwissSlotRefs: SlotRef[] = slots
			.filter((s) => s.phase === "swiss")
			.map((s) => ({
				slot_id: s.slot_id,
				phase: "swiss",
				division: s.division,
				swiss_seed: s.swiss_seed,
				championship_seed: null,
				withdrawn: false,
			}));
		const standings = computeStandings(allSwissSlotRefs, allSwissRefs, config);
		const ranked = rankStandings(standings, allSwissRefs);
		const seedOrder = ranked.slice(0, qualifiers).map((r) => r.slot_id);

		// Championship slots: seeds 1..N, identity (stored name + claim state)
		// copied from the source Swiss slot.
		const champSlotIdBySeed: Record<number, string> = {};
		seedOrder.forEach((sourceSlotId, i) => {
			const seed = i + 1;
			const slotId = makeId();
			const source = slots.find((s) => s.slot_id === sourceSlotId);
			const username =
				source?.discord_username ??
				nameBySlot.get(sourceSlotId) ??
				playerHandle(i);
			slots.push({
				slot_id: slotId,
				phase: "championship",
				division: null,
				swiss_seed: null,
				championship_seed: seed,
				discord_username: username,
				discord_id: source?.discord_id ?? null,
				user_id: source?.user_id ?? null,
				source_slot_id: sourceSlotId,
			});
			nameBySlot.set(slotId, username);
			userIdBySlot.set(slotId, source?.user_id ?? null);
			champSeedBySlot.set(slotId, seed);
			champSlotIdBySeed[seed] = slotId;
		});

		const championshipSlotBySwissSlot =
			indexChampionshipSlotsBySwissSlot(slots);

		const round1 = buildChampionshipRound1(qualifiers);
		bracketSize = round1.bracket_size;
		byeCount = round1.bye_count;
		const totalRounds = Math.log2(bracketSize);

		// How many trailing real matches of a round are left pending.
		// mid-championship leaves one in the Semifinal-or-smaller round (≤2
		// matches). mid-quarterfinal leaves the later half of the Quarterfinal's,
		// so the round shows decided and pending matches side by side.
		const pendingIn = (roundNumber: number, pairings: Pairing[]): number => {
			if (fill === "mid-championship") return pairings.length <= 2 ? 1 : 0;
			if (fill === "mid-quarterfinal" && roundNumber === totalRounds - 2) {
				const real = pairings.filter((p) => p.slot_b_id !== null).length;
				return Math.ceil(real / 2);
			}
			return 0;
		};

		// Round 1 — built from the bracket template.
		const r1Pairings: Pairing[] = round1.matches.map((t) => ({
			slot_a_id: champSlotIdBySeed[t.seed_a],
			slot_b_id: t.is_bye ? null : champSlotIdBySeed[t.seed_b],
		}));
		const r1Id = makeId();
		const r1Pending = pendingIn(1, r1Pairings);
		const r1Partial = r1Pending > 0;
		rounds.push({
			round_id: r1Id,
			phase: "championship",
			division: null,
			round_number: 1,
			status: r1Partial ? "in_progress" : "complete",
		});
		emitDecidedRound({
			roundId: r1Id,
			roundNumber: 1,
			phase: "championship",
			division: null,
			withMaps: assignMapsToPairings(
				r1Pairings,
				mapPool,
				withSwissMapHistory(refs, championshipSlotBySwissSlot),
				`${tournamentId}|championship|r1`,
			),
			seedBySlot: champSeedBySlot,
			nameBySlot,
			userIdBySlot,
			matches,
			refs,
			makeId,
			pendingReal: r1Pending,
		});

		// Later rounds, created as the Worker's advanceChampionship creates
		// them: each match whose two feeders are decided, with its map drawn
		// on its own (seeded per match) and the round's earlier matches as the
		// spread preference's used scripts. A round after a partial one holds
		// only the pairs its decided feeders make, and leaves them pending.
		const roundNumberById = new Map(
			rounds
				.filter((r) => r.phase === "championship")
				.map((r) => [r.round_id, r.round_number]),
		);
		let priorPartial = r1Partial;
		for (let roundNumber = 2; roundNumber <= totalRounds; roundNumber++) {
			const ready = readyChampionshipMatches(
				matches.flatMap((m) => {
					const n = roundNumberById.get(m.round_id);
					return n === undefined ? [] : [{ ...m, round_number: n }];
				}),
				round1.matches.length,
			).filter((m) => m.round_number === roundNumber);
			if (ready.length === 0) break;
			const history = withSwissMapHistory(refs, championshipSlotBySwissSlot);
			const usedScripts = new Set<string>();
			const withMaps: MapAssignment[] = ready.map((m) => {
				const entry = assignMap(
					m.slot_a_id,
					m.slot_b_id,
					mapPool,
					history,
					createRng(
						`${tournamentId}|championship|r${roundNumber}|m${m.match_index}`,
					),
					usedScripts,
				);
				usedScripts.add(entry.script);
				return {
					slot_a_id: m.slot_a_id,
					slot_b_id: m.slot_b_id,
					map_pool_id: entry.id,
					map_script: entry.script,
				};
			});
			const pending = priorPartial
				? ready.length
				: pendingIn(roundNumber, withMaps);
			const partial =
				pending > 0 ||
				ready.length <
					championshipRoundMatchCount(round1.matches.length, roundNumber);
			const roundId = makeId();
			rounds.push({
				round_id: roundId,
				phase: "championship",
				division: null,
				round_number: roundNumber,
				status: partial ? "in_progress" : "complete",
			});
			roundNumberById.set(roundId, roundNumber);
			emitDecidedRound({
				roundId,
				roundNumber,
				phase: "championship",
				division: null,
				withMaps,
				matchIndexes: ready.map((m) => m.match_index),
				seedBySlot: champSeedBySlot,
				nameBySlot,
				userIdBySlot,
				matches,
				refs,
				makeId,
				pendingReal: pending,
			});
			priorPartial = partial;
		}
	}

	// Assign persisted global "Match N" as a final pass: dense, append-only,
	// byes unnumbered, in the same canonical order the Worker's round-generation
	// builders and the migration-0030 backfill use (phase → round → division →
	// within-round index). A pass rather than inline during emission because the
	// Swiss rounds above are emitted division-by-division (all of A, then all of
	// B), not in that interleaved order. The Worker numbers a championship match
	// after round 1 when it creates it; the fixture decides each round's pairs
	// in bracket order, so creation order and this order agree.
	const roundById = new Map(rounds.map((r) => [r.round_id, r]));
	const phaseRank = (p: Phase): number => (p === "swiss" ? 0 : 1);
	const divisionRank = (d: Division | null): number =>
		d === "A" ? 0 : d === "B" ? 1 : 2;
	matches
		.filter((m) => m.status !== "bye")
		.sort((a, b) => {
			const ra = roundById.get(a.round_id)!;
			const rb = roundById.get(b.round_id)!;
			return (
				phaseRank(ra.phase) - phaseRank(rb.phase) ||
				ra.round_number - rb.round_number ||
				divisionRank(ra.division) - divisionRank(rb.division) ||
				a.match_index - b.match_index
			);
		})
		.forEach((m, i) => {
			m.match_number = i + 1;
		});

	const { predictions, championPredictions } = opts.predictions
		? planPredictions({
				users,
				slots,
				rounds,
				matches,
				nameBySlot,
				userIdBySlot,
				champSeedBySlot,
			})
		: { predictions: [], championPredictions: [] };

	const tournament: SeedTournamentRow = {
		tournament_id: tournamentId,
		slug: opts.slug,
		name,
		description: `Local seed fixture (fill=${fill}).`,
		status: tournamentStatus,
		division_a_name: "Division A",
		division_b_name: "Division B",
		swiss_wins_to_advance: config.swiss_wins_to_advance,
		swiss_losses_to_eliminate: config.swiss_losses_to_eliminate,
		swiss_max_rounds: config.swiss_max_rounds,
		map_pool: mapPool,
		completed: fill === "complete",
	};

	return {
		tournament,
		users,
		slots,
		rounds,
		matches,
		predictions,
		championPredictions,
		summary: {
			fill,
			swissPlayers: totalPlayers,
			qualifiers: reachesChampionship ? qualifiers : 0,
			bracketSize,
			byeCount,
			predictions: predictions.length,
			championPredictions: championPredictions.length,
		},
	};
}

// ---------------------------------------------------------------------------
// Predictions
// ---------------------------------------------------------------------------

interface PlanPredictionsArgs {
	users: SeedUserRow[];
	slots: SeedSlotRow[];
	rounds: SeedRoundRow[];
	matches: SeedMatchRow[];
	nameBySlot: Map<string, string>;
	userIdBySlot: Map<string, string | null>;
	champSeedBySlot: Map<string, number>;
}

// Picks by every fixture user on every real championship match, and one
// champion pick each. Each pick is decided by a roll hashed from the user and
// the match number, so the planner stays free of Math.random. About one pick
// in five is skipped, and about seven in ten name the better seed, which wins
// every decided match here, so the leaderboard has a spread. A user never
// picks a match they play in (PARTICIPANT_CANNOT_PREDICT).
//
// Every pending match but the last is also locked, so the fixture shows a
// closed match that is still unplayed next to an open one.
function planPredictions(args: PlanPredictionsArgs): {
	predictions: SeedPredictionRow[];
	championPredictions: SeedChampionPredictionRow[];
} {
	const champRoundIds = new Set(
		args.rounds
			.filter((r) => r.phase === "championship")
			.map((r) => r.round_id),
	);
	const champMatches = args.matches
		.filter((m) => champRoundIds.has(m.round_id) && m.slot_b_id !== null)
		.sort((a, b) => a.match_number! - b.match_number!);
	const champSlots = args.slots.filter((s) => s.phase === "championship");

	const pending = champMatches.filter((m) => m.status === "pending");
	for (const m of pending.slice(0, -1)) m.prediction_locked = true;

	// The seats as the Worker's pick write snapshots them. A fixture has no
	// substitutes, so the live seat is also who played a decided match.
	const seat = (
		slotId: string,
	): { user_id: string | null; username: string | null } => ({
		user_id: args.userIdBySlot.get(slotId) ?? null,
		username: args.nameBySlot.get(slotId) ?? null,
	});

	const predictions: SeedPredictionRow[] = [];
	const championPredictions: SeedChampionPredictionRow[] = [];
	for (const u of args.users) {
		for (const m of champMatches) {
			const a = seat(m.slot_a_id);
			const b = seat(m.slot_b_id!);
			if (a.user_id === u.user_id || b.user_id === u.user_id) continue;
			const roll = fnv1a32(`${u.user_id}|match|${m.match_number}`);
			if (roll % 100 < 20) continue;
			const favourite = betterSeedWinner(
				m.slot_a_id,
				m.slot_b_id!,
				args.champSeedBySlot,
			);
			const underdog = favourite === m.slot_a_id ? m.slot_b_id! : m.slot_a_id;
			predictions.push({
				match_id: m.match_id,
				user_id: u.user_id,
				picked_slot_id: (roll >>> 8) % 100 < 70 ? favourite : underdog,
				slot_a_user_id: a.user_id,
				slot_a_username: a.username,
				slot_b_user_id: b.user_id,
				slot_b_username: b.username,
			});
		}

		const roll = fnv1a32(`${u.user_id}|champion`);
		if (roll % 100 < 20) continue;
		const picked = champSlots[(roll >>> 8) % champSlots.length];
		championPredictions.push({
			user_id: u.user_id,
			picked_slot_id: picked.slot_id,
			picked_user_id: picked.user_id,
			picked_username: picked.discord_username,
		});
	}
	return { predictions, championPredictions };
}

// ---------------------------------------------------------------------------
// Round emission
// ---------------------------------------------------------------------------

interface EmitRoundArgs {
	roundId: string;
	roundNumber: number;
	phase: Phase;
	division: Division | null;
	// The round's pairings with their maps, drawn by the caller the way the
	// Worker draws that round.
	withMaps: MapAssignment[];
	// Each pairing's match_index. Default: 1..N in order, a whole round.
	matchIndexes?: number[];
	seedBySlot: Map<string, number>;
	nameBySlot: Map<string, string>;
	userIdBySlot: Map<string, string | null>;
	matches: SeedMatchRow[];
	refs: MatchRef[];
	makeId: () => string;
	// The highest-index N *real* (non-bye) matches are left pending — used to
	// render a round that's under way but not finished. Default 0.
	pendingReal?: number;
}

// Build one round's match rows. Byes auto-advance slot_a; real matches are
// decided by the better seed (lower seed number wins), with both occupants
// snapshotted — except optional trailing real matches left pending.
function emitDecidedRound(args: EmitRoundArgs): void {
	const withMaps = args.withMaps;

	// Indexes of the last pendingReal real (non-bye) pairings.
	const realIndexes = withMaps.flatMap((p, i) =>
		p.slot_b_id !== null ? [i] : [],
	);
	const pendingIndexes = new Set(
		realIndexes.slice(
			Math.max(0, realIndexes.length - (args.pendingReal ?? 0)),
		),
	);

	for (let i = 0; i < withMaps.length; i++) {
		const p = withMaps[i];
		const matchId = args.makeId();
		const isBye = p.slot_b_id === null;
		const leavePending = pendingIndexes.has(i);
		const aName = args.nameBySlot.get(p.slot_a_id) ?? null;
		const bName = p.slot_b_id
			? (args.nameBySlot.get(p.slot_b_id) ?? null)
			: null;

		let status: MatchStatus;
		let winner: string | null;
		if (isBye) {
			status = "bye";
			winner = p.slot_a_id;
		} else if (leavePending) {
			status = "pending";
			winner = null;
		} else {
			status = "complete";
			winner = betterSeedWinner(p.slot_a_id, p.slot_b_id!, args.seedBySlot);
		}

		const decided = status === "complete" || status === "bye";
		args.matches.push({
			match_id: matchId,
			round_id: args.roundId,
			slot_a_id: p.slot_a_id,
			slot_b_id: p.slot_b_id,
			map_pool_id: p.map_pool_id,
			map_script: p.map_script,
			// Real matches default pick order to slot_b (the player listed second
			// chooses nation pick order or turn order); byes have no pick order.
			pick_order_winner_slot_id: isBye ? null : p.slot_b_id,
			status,
			winner_slot_id: winner,
			match_index: args.matchIndexes?.[i] ?? i + 1,
			// Filled by the canonical-order numbering pass in the planner; byes
			// stay null (never numbered).
			match_number: null,
			// Snapshot occupants on decided matches only; pending resolve live.
			slot_a_username: decided ? aName : null,
			slot_b_username: decided ? bName : null,
			slot_a_user_id: decided
				? (args.userIdBySlot.get(p.slot_a_id) ?? null)
				: null,
			slot_b_user_id:
				decided && p.slot_b_id
					? (args.userIdBySlot.get(p.slot_b_id) ?? null)
					: null,
			prediction_locked: false,
		});

		if (decided) {
			args.refs.push({
				match_id: matchId,
				round_id: args.roundId,
				round_number: args.roundNumber,
				phase: args.phase,
				division: args.division,
				slot_a_id: p.slot_a_id,
				slot_b_id: p.slot_b_id,
				map_pool_id: p.map_pool_id,
				map_script: p.map_script,
				status,
				winner_slot_id: winner,
			});
		}
	}
}

// The better seed (lower seed number) wins. Falls back to slot_a if a seed is
// somehow missing (shouldn't happen).
function betterSeedWinner(
	a: string,
	b: string,
	seedBySlot: Map<string, number>,
): string {
	const sa = seedBySlot.get(a) ?? Infinity;
	const sb = seedBySlot.get(b) ?? Infinity;
	return sa <= sb ? a : b;
}

// Flip a fully-decided round back to in_progress with its real matches pending
// (byes stay decided). Used for the mid-swiss cutoff. Removes the un-decided
// matches from `refs` so standings/pairing no longer count them.
function makeRoundPending(
	roundId: string,
	rounds: SeedRoundRow[],
	matches: SeedMatchRow[],
	refs: MatchRef[],
): void {
	const round = rounds.find((r) => r.round_id === roundId);
	if (round) round.status = "in_progress";
	for (const m of matches) {
		if (m.round_id !== roundId) continue;
		if (m.status === "bye") continue; // byes can't be "un-played"
		m.status = "pending";
		m.winner_slot_id = null;
		m.slot_a_username = null;
		m.slot_b_username = null;
		m.slot_a_user_id = null;
		m.slot_b_user_id = null;
	}
	// Drop this round's now-pending matches from the algorithm refs.
	for (let i = refs.length - 1; i >= 0; i--) {
		if (refs[i].round_id === roundId && refs[i].status !== "bye") {
			refs.splice(i, 1);
		}
	}
}
