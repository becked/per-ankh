// Championship predictions (docs/tournament-predictions-design.md, migration
// 0066). Any signed-in user picks the winner of each championship match and
// one champion; points come from match results at read time, so an admin edit
// or revert needs nothing recomputed.
//
// Three rules shape everything here:
// - A match's picks close at its lock (isPredictionLocked). The lock moves only
//   while it is in the future, so nothing reopens a match that has started.
// - Nobody else's picks on a match are visible until it is decided: the read
//   returns a count until then, and the split after.
// - A pick names the players in both seats when it was made. If a substitute
//   changes either seat, the pick is void: it scores nothing, and the user can
//   pick the new matchup while the match is still open (sameOccupant, data.ts).
//   A substitution never moves the lock, so a match whose first sitting has
//   passed stays closed to the new matchup.

import { logError } from "../log";
import { PredictionPickSchema } from "../schemas/tournament";
import {
	cloudCorsHeaders,
	errorResponse,
	jsonResponse,
	parseJsonBody,
} from "../util";
import { countEventsSince } from "../games";
import {
	isMatchParticipant,
	loadMatch,
	loadMatches,
	loadRound,
	loadRounds,
	loadSlots,
	loadTournamentById,
	sameOccupant,
	type MatchPart,
	type MatchRow,
	type RoundRow,
	type SeatOccupant,
	type SlotRow,
	type TournamentEnv,
	type TournamentRow,
} from "./data";
import { TOURNAMENT_PREDICTION_ACTIONS_PER_HOUR } from "./limits";
import {
	loadUserIdentities,
	loadViewableTournament,
	tournamentNotFound,
	type TournamentPublicEnv,
	type UserIdentity,
} from "./public";
import { authedSession, type TournamentPlayerEnv } from "./player";

// The Final is worth this much; each round before it is worth half the next.
const FINAL_POINTS = 16;
// A correct champion pick is worth the same as a correct Final pick.
const CHAMPION_POINTS = 16;

// ---------------------------------------------------------------------------
// Pure rules (unit-tested in predictions.test.ts)
// ---------------------------------------------------------------------------

function parseInstant(iso: string): number {
	return Date.parse(iso);
}

// Picks on a match are closed once it is decided, or once its lock time has
// passed. A match with no lock time stays open until it is decided.
export function isPredictionLocked(
	match: Pick<MatchRow, "status" | "prediction_lock_at">,
	now: number,
): boolean {
	if (match.status !== "pending") return true;
	return (
		match.prediction_lock_at != null &&
		parseInstant(match.prediction_lock_at) <= now
	);
}

function earliestStart(parts: MatchPart[]): string | null {
	let best: string | null = null;
	for (const p of parts) {
		if (p.scheduled_at == null) continue;
		if (best == null || parseInstant(p.scheduled_at) < parseInstant(best)) {
			best = p.scheduled_at;
		}
	}
	return best;
}

// The lock after a schedule edit: the earliest scheduled part, unless the
// current lock has already passed. Once passed it never moves, so moving or
// deleting a part that was already played can't reopen picks.
export function lockAfterScheduleEdit(
	currentLock: string | null,
	parts: MatchPart[],
	now: number,
): string | null {
	if (currentLock != null && parseInstant(currentLock) <= now) {
		return currentLock;
	}
	return earliestStart(parts);
}

// The lock after an admin sets a decided match back to pending: unchanged if
// it has already passed, else now. The match was played, so it stays closed.
export function lockAfterRevert(
	currentLock: string | null,
	now: number,
): string {
	if (currentLock != null && parseInstant(currentLock) <= now) {
		return currentLock;
	}
	return new Date(now).toISOString();
}

// Points for a correct pick in championship round `roundNumber` of
// `totalRounds`. Counted back from the Final, so a smaller bracket simply has
// fewer rounds.
export function roundPoints(roundNumber: number, totalRounds: number): number {
	return FINAL_POINTS >> Math.max(0, totalRounds - roundNumber);
}

// Number of championship rounds: log2 of the bracket size. Round 1 holds every
// seat, byes included, so its match count is half the bracket.
export function championshipRoundCount(round1MatchCount: number): number {
	let rounds = 0;
	for (let size = round1MatchCount * 2; size > 1; size >>= 1) rounds++;
	return rounds;
}

export type PickOutcome = "open" | "locked" | "correct" | "wrong" | "void";

interface PickSeats {
	slot_a_user_id: string | null;
	slot_a_username: string | null;
	slot_b_user_id: string | null;
	slot_b_username: string | null;
}

function seat(userId: string | null, username: string | null): SeatOccupant {
	return { user_id: userId, username };
}

// Who sits in each seat now: the report-time snapshot once decided, the live
// slots while pending.
function matchSeats(
	match: MatchRow,
	slotById: Map<string, SlotRow>,
): [SeatOccupant, SeatOccupant | null] {
	if (match.status !== "pending") {
		return [
			seat(match.slot_a_user_id, match.slot_a_username),
			match.slot_b_id == null
				? null
				: seat(match.slot_b_user_id, match.slot_b_username),
		];
	}
	const a = slotById.get(match.slot_a_id);
	const b = match.slot_b_id == null ? undefined : slotById.get(match.slot_b_id);
	return [
		seat(a?.user_id ?? null, a?.discord_username ?? null),
		b ? seat(b.user_id, b.discord_username) : null,
	];
}

// Whether a pick still describes this matchup.
function pickStands(
	pick: PickSeats,
	seats: [SeatOccupant, SeatOccupant | null],
): boolean {
	const [a, b] = seats;
	return (
		b != null &&
		sameOccupant(seat(pick.slot_a_user_id, pick.slot_a_username), a) &&
		sameOccupant(seat(pick.slot_b_user_id, pick.slot_b_username), b)
	);
}

// A pick's outcome. Forfeits are a wash: no pick on one counts, so nobody gains
// from arranging one.
function pickOutcome(
	match: MatchRow,
	pickedSlotId: string,
	stands: boolean,
	now: number,
): PickOutcome {
	if (!stands || match.status === "forfeit") return "void";
	if (match.status === "complete") {
		return match.winner_slot_id === pickedSlotId ? "correct" : "wrong";
	}
	return isPredictionLocked(match, now) ? "locked" : "open";
}

// ---------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------

interface PredictionRow extends PickSeats {
	match_id: string;
	user_id: string;
	picked_slot_id: string;
}

interface ChampionPredictionRow {
	user_id: string;
	picked_slot_id: string;
	picked_user_id: string | null;
	picked_username: string | null;
}

async function loadPredictions(
	env: TournamentEnv,
	tournamentId: string,
): Promise<PredictionRow[]> {
	const res = await env.SHARE_DB.prepare(
		`SELECT match_id, user_id, picked_slot_id,
		        slot_a_user_id, slot_a_username, slot_b_user_id, slot_b_username
		 FROM tournament_predictions WHERE tournament_id = ?`,
	)
		.bind(tournamentId)
		.all<PredictionRow>();
	return res.results ?? [];
}

async function loadChampionPredictions(
	env: TournamentEnv,
	tournamentId: string,
): Promise<ChampionPredictionRow[]> {
	const res = await env.SHARE_DB.prepare(
		`SELECT user_id, picked_slot_id, picked_user_id, picked_username
		 FROM tournament_champion_predictions WHERE tournament_id = ?`,
	)
		.bind(tournamentId)
		.all<ChampionPredictionRow>();
	return res.results ?? [];
}

// ---------------------------------------------------------------------------
// The bracket as predictions see it
// ---------------------------------------------------------------------------

interface ChampionshipView {
	rounds: RoundRow[]; // championship rounds, by round_number
	matches: MatchRow[]; // championship matches, byes excluded
	roundNumberById: Map<string, number>;
	totalRounds: number;
	slotById: Map<string, SlotRow>;
	championshipSlots: SlotRow[];
	final: MatchRow | null; // the decided Final, once there is one
}

function championshipView(
	tournament: TournamentRow,
	slots: SlotRow[],
	rounds: RoundRow[],
	matches: MatchRow[],
): ChampionshipView {
	const champRounds = rounds
		.filter((r) => r.phase === "championship")
		.sort((x, y) => x.round_number - y.round_number);
	const roundNumberById = new Map(
		champRounds.map((r) => [r.round_id, r.round_number]),
	);
	const champMatches = matches.filter((m) => roundNumberById.has(m.round_id));
	const round1 = champRounds[0];
	const round1Count = round1
		? champMatches.filter((m) => m.round_id === round1.round_id).length
		: 0;
	const totalRounds = championshipRoundCount(round1Count);
	const lastRound = champRounds[champRounds.length - 1];
	const lastMatches = lastRound
		? champMatches.filter((m) => m.round_id === lastRound.round_id)
		: [];
	const final =
		tournament.status === "complete" &&
		lastRound?.round_number === totalRounds &&
		lastMatches.length === 1 &&
		lastMatches[0].winner_slot_id != null
			? lastMatches[0]
			: null;
	return {
		rounds: champRounds,
		matches: champMatches.filter((m) => m.status !== "bye"),
		roundNumberById,
		totalRounds,
		slotById: new Map(slots.map((s) => [s.slot_id, s])),
		championshipSlots: slots.filter((s) => s.phase === "championship"),
		final,
	};
}

// The champion pick is open until every first-round match has locked. This
// returns the open first-round match that locks last, the one whose lock
// closes the pick (a match with no lock time locks only when decided, so it
// counts as last), or null once the pick has closed.
function championCloser(
	tournament: TournamentRow,
	view: ChampionshipView,
	now: number,
): MatchRow | null {
	if (tournament.status !== "championship") return null;
	const round1 = view.rounds[0];
	if (!round1) return null;
	let closer: MatchRow | null = null;
	for (const m of view.matches) {
		if (m.round_id !== round1.round_id || isPredictionLocked(m, now)) continue;
		const later =
			closer == null ||
			(closer.prediction_lock_at != null &&
				(m.prediction_lock_at == null ||
					parseInstant(m.prediction_lock_at) >
						parseInstant(closer.prediction_lock_at)));
		if (later) closer = m;
	}
	return closer;
}

// Seats knocked out of the championship: the loser of every decided match.
// A forfeit knocks out its loser too.
function eliminatedSlotIds(view: ChampionshipView): Set<string> {
	const out = new Set<string>();
	for (const m of view.matches) {
		if (m.winner_slot_id == null || m.slot_b_id == null) continue;
		out.add(m.winner_slot_id === m.slot_a_id ? m.slot_b_id : m.slot_a_id);
	}
	return out;
}

function championOutcome(
	pick: ChampionPredictionRow,
	view: ChampionshipView,
	eliminated: Set<string>,
): "pending" | "correct" | "wrong" | "void" {
	const pickedSeat = seat(pick.picked_user_id, pick.picked_username);
	// The winning seat is judged by who played the Final, from its snapshot.
	if (view.final && pick.picked_slot_id === view.final.winner_slot_id) {
		const winnerIsA = view.final.winner_slot_id === view.final.slot_a_id;
		const winnerSeat = winnerIsA
			? seat(view.final.slot_a_user_id, view.final.slot_a_username)
			: seat(view.final.slot_b_user_id, view.final.slot_b_username);
		return sameOccupant(pickedSeat, winnerSeat) ? "correct" : "void";
	}
	// Any other seat is void once someone else holds it, before the Final and
	// after it alike.
	const slot = view.slotById.get(pick.picked_slot_id);
	if (
		!slot ||
		!sameOccupant(pickedSeat, seat(slot.user_id, slot.discord_username))
	) {
		return "void";
	}
	return view.final || eliminated.has(pick.picked_slot_id)
		? "wrong"
		: "pending";
}

// ---------------------------------------------------------------------------
// GET /v1/tournaments/:id/predictions
// ---------------------------------------------------------------------------

export interface PredictionMatch {
	match_id: string;
	round_number: number;
	points: number;
	locked: boolean;
	// Picks that still describe this matchup. Always shown.
	pick_count: number;
	// slot_id → picks. Null until the match is decided.
	split: Record<string, number> | null;
	my_pick: { slot_id: string; outcome: PickOutcome } | null;
	// Whether the viewer can make or change a pick right now.
	can_pick: boolean;
}

export interface PredictionLeaderboardRow extends UserIdentity {
	user_id: string;
	// 1-based. Rows compareTallies can't separate share a rank (1, 1, 3).
	rank: number;
	points: number;
	correct: number;
	champion_correct: boolean;
}

export type PredictionsResponse = {
	total_rounds: number;
	// What a correct pick is worth in each round, round 1 first.
	round_points: number[];
	champion_points: number;
	matches: PredictionMatch[];
	champion: {
		open: boolean;
		pick_count: number;
		// slot_id → picks. Null until the tournament is complete.
		split: Record<string, number> | null;
		my_pick: {
			slot_id: string;
			outcome: "pending" | "correct" | "wrong" | "void";
		} | null;
		// Seats the viewer may pick as champion right now (still in, not
		// withdrawn). Empty when the pick is closed or the viewer is signed out.
		eligible_slot_ids: string[];
	};
	leaderboard: PredictionLeaderboardRow[];
};

interface Tally {
	points: number;
	correct: number;
	champion: boolean;
	// Points by round_number, compared from the Final down to break ties.
	byRound: number[];
}

export function compareTallies(a: Tally, b: Tally): number {
	if (a.points !== b.points) return b.points - a.points;
	if (a.champion !== b.champion) return a.champion ? -1 : 1;
	const len = Math.max(a.byRound.length, b.byRound.length);
	for (let r = len - 1; r >= 0; r--) {
		const diff = (b.byRound[r] ?? 0) - (a.byRound[r] ?? 0);
		if (diff !== 0) return diff;
	}
	return 0;
}

export async function handleTournamentPredictions(
	idOrSlug: string,
	request: Request,
	env: TournamentPublicEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const loaded = await loadViewableTournament(env, request, idOrSlug, cors);
	if (loaded instanceof Response) return loaded;
	const { session, tournament } = loaded;
	const viewerId = session?.data.user_id ?? null;
	const tid = tournament.tournament_id;

	const [slots, rounds, matches, picks, championPicks] = await Promise.all([
		loadSlots(env, tid),
		loadRounds(env, tid),
		loadMatches(env, tid),
		loadPredictions(env, tid),
		loadChampionPredictions(env, tid),
	]);
	const now = Date.now();
	const view = championshipView(tournament, slots, rounds, matches);
	const matchById = new Map(view.matches.map((m) => [m.match_id, m]));
	const eliminated = eliminatedSlotIds(view);

	const tallies = new Map<string, Tally>();
	const tallyFor = (userId: string): Tally => {
		let t = tallies.get(userId);
		if (!t) {
			t = { points: 0, correct: 0, champion: false, byRound: [] };
			tallies.set(userId, t);
		}
		return t;
	};

	interface MatchAgg {
		count: number;
		split: Map<string, number>;
		mine: { slot_id: string; outcome: PickOutcome } | null;
	}
	const aggByMatch = new Map<string, MatchAgg>();
	for (const p of picks) {
		const m = matchById.get(p.match_id);
		if (!m) continue;
		const stands = pickStands(p, matchSeats(m, view.slotById));
		const outcome = pickOutcome(m, p.picked_slot_id, stands, now);
		const agg = aggByMatch.get(m.match_id) ?? {
			count: 0,
			split: new Map<string, number>(),
			mine: null,
		};
		aggByMatch.set(m.match_id, agg);
		if (p.user_id === viewerId)
			agg.mine = { slot_id: p.picked_slot_id, outcome };
		const t = tallyFor(p.user_id);
		if (outcome === "void") continue;
		agg.count++;
		agg.split.set(p.picked_slot_id, (agg.split.get(p.picked_slot_id) ?? 0) + 1);
		if (outcome === "correct") {
			const round = view.roundNumberById.get(m.round_id)!;
			const pts = roundPoints(round, view.totalRounds);
			t.points += pts;
			t.correct++;
			t.byRound[round] = (t.byRound[round] ?? 0) + pts;
		}
	}

	// A participant can't pick their own match. Resolved once per pending
	// match the viewer could otherwise pick.
	const viewerSeatSlotIds = new Set(
		viewerId == null
			? []
			: slots.filter((s) => s.user_id === viewerId).map((s) => s.slot_id),
	);

	const outMatches: PredictionMatch[] = view.matches.map((m) => {
		const agg = aggByMatch.get(m.match_id);
		const round = view.roundNumberById.get(m.round_id)!;
		const locked = isPredictionLocked(m, now);
		const decided = m.status !== "pending";
		const playing =
			viewerSeatSlotIds.has(m.slot_a_id) ||
			(m.slot_b_id != null && viewerSeatSlotIds.has(m.slot_b_id));
		return {
			match_id: m.match_id,
			round_number: round,
			points: roundPoints(round, view.totalRounds),
			locked,
			pick_count: agg?.count ?? 0,
			split: decided ? Object.fromEntries(agg?.split ?? []) : null,
			my_pick: agg?.mine ?? null,
			can_pick: viewerId != null && !locked && m.slot_b_id != null && !playing,
		};
	});

	const champOpen = championCloser(tournament, view, now) != null;
	const champSplit = new Map<string, number>();
	let champCount = 0;
	let myChampion: PredictionsResponse["champion"]["my_pick"] = null;
	for (const c of championPicks) {
		const outcome = championOutcome(c, view, eliminated);
		if (c.user_id === viewerId) {
			myChampion = { slot_id: c.picked_slot_id, outcome };
		}
		const t = tallyFor(c.user_id);
		if (outcome === "void") continue;
		champCount++;
		champSplit.set(
			c.picked_slot_id,
			(champSplit.get(c.picked_slot_id) ?? 0) + 1,
		);
		if (outcome === "correct") {
			t.points += CHAMPION_POINTS;
			t.champion = true;
		}
	}

	const identities = await loadUserIdentities(env, tallies.keys());
	const sorted = [...tallies.entries()].sort(
		([ua, a], [ub, b]) =>
			compareTallies(a, b) ||
			(identities.get(ua)?.display_name ?? ua).localeCompare(
				identities.get(ub)?.display_name ?? ub,
			),
	);
	// A tie the tie-breaks can't separate shares a rank, as tied standings do
	// (rankStandings): the order within it is only alphabetical.
	const leaderboard: PredictionLeaderboardRow[] = [];
	for (const [i, [userId, t]] of sorted.entries()) {
		const prev = leaderboard[i - 1];
		leaderboard.push({
			user_id: userId,
			rank:
				prev && compareTallies(sorted[i - 1][1], t) === 0 ? prev.rank : i + 1,
			avatar_url: identities.get(userId)?.avatar_url ?? null,
			display_name: identities.get(userId)?.display_name ?? null,
			slug: identities.get(userId)?.slug ?? null,
			points: t.points,
			correct: t.correct,
			champion_correct: t.champion,
		});
	}

	const body: PredictionsResponse = {
		total_rounds: view.totalRounds,
		round_points: Array.from({ length: view.totalRounds }, (_, i) =>
			roundPoints(i + 1, view.totalRounds),
		),
		champion_points: CHAMPION_POINTS,
		matches: outMatches,
		champion: {
			open: champOpen,
			pick_count: champCount,
			split:
				tournament.status === "complete"
					? Object.fromEntries(champSplit)
					: null,
			my_pick: myChampion,
			eligible_slot_ids:
				champOpen && viewerId != null
					? view.championshipSlots
							.filter(
								(s) => s.withdrawn_at == null && !eliminated.has(s.slot_id),
							)
							.map((s) => s.slot_id)
					: [],
		},
		leaderboard,
	};
	return jsonResponse(body, 200, cors);
}

// ---------------------------------------------------------------------------
// Writes: POST/DELETE …/matches/:match_id/prediction, …/predictions/champion
// ---------------------------------------------------------------------------

// Session + per-user budget, shared by the four writes.
async function authedPredictor(
	env: TournamentPlayerEnv,
	request: Request,
	cors: Record<string, string>,
): Promise<{ ok: true; userId: string } | { ok: false; response: Response }> {
	const auth = await authedSession(env, request, cors);
	if (!auth.ok) return auth;
	const count = await countEventsSince(
		env.EVENTS_DB,
		"tournament_prediction",
		"user_id",
		auth.userId,
	);
	if (count >= TOURNAMENT_PREDICTION_ACTIONS_PER_HOUR) {
		return {
			ok: false,
			response: errorResponse(
				"Prediction rate limit exceeded",
				429,
				cors,
				"RATE_LIMIT_TOURNAMENT_PREDICTION",
			),
		};
	}
	return auth;
}

// Rate-limit ledger, written once a pick write has committed, the way the
// schedule writers record theirs (player.ts, admin.ts). Best-effort: the write
// already landed, so a ledger failure must not fail the request. 24h retention
// bucket; the budget reads a 1h window.
async function recordPredictionWrite(
	env: TournamentPlayerEnv,
	userId: string,
): Promise<void> {
	await env.EVENTS_DB.prepare(
		"INSERT INTO events (event_type, user_id) VALUES ('tournament_prediction', ?)",
	)
		.bind(userId)
		.run()
		.catch((e: unknown) => {
			logError("tournament_prediction_ledger_failed", e, { user_id: userId });
		});
}

// The guard on every pick write, set or clear: the match is still pending
// with the lock the handler read, so a result or reschedule that lands
// mid-request refuses the write instead of letting it change a closed match.
// Binds the match_id, then the lock as read.
const OPEN_AS_READ = `EXISTS (
	SELECT 1 FROM tournament_matches
	WHERE match_id = ? AND status = 'pending' AND prediction_lock_at IS ?
)`;

// A clear that removed nothing either found no pick or found the match
// closed. This tells the two apart.
async function openAsRead(
	env: TournamentPlayerEnv,
	match: Pick<MatchRow, "match_id" | "prediction_lock_at">,
): Promise<boolean> {
	const row = await env.SHARE_DB.prepare(`SELECT ${OPEN_AS_READ} AS open`)
		.bind(match.match_id, match.prediction_lock_at)
		.first<{ open: number }>();
	return row?.open === 1;
}

function matchPicksClosed(cors: Record<string, string>): Response {
	return errorResponse(
		"Predictions on this match are closed",
		409,
		cors,
		"PREDICTION_LOCKED",
	);
}

function championPicksClosed(cors: Record<string, string>): Response {
	return errorResponse(
		"Champion picks are closed",
		409,
		cors,
		"PREDICTION_LOCKED",
	);
}

// The championship match a match-pick write targets, with every refusal that
// doesn't depend on the body.
async function predictableMatch(
	env: TournamentPlayerEnv,
	tournamentId: string,
	matchId: string,
	userId: string,
	cors: Record<string, string>,
): Promise<MatchRow | Response> {
	const match = await loadMatch(env, matchId);
	const round = match ? await loadRound(env, match.round_id) : null;
	if (!match || !round || round.tournament_id !== tournamentId) {
		return errorResponse("Match not found", 404, cors, "MATCH_NOT_FOUND");
	}
	if (round.phase !== "championship" || match.slot_b_id == null) {
		return errorResponse(
			"Only championship matches take predictions",
			409,
			cors,
			"NOT_PREDICTABLE",
		);
	}
	if (isPredictionLocked(match, Date.now())) return matchPicksClosed(cors);
	if (await isMatchParticipant(env, match, userId)) {
		return errorResponse(
			"Players can't predict their own match",
			403,
			cors,
			"PARTICIPANT_CANNOT_PREDICT",
		);
	}
	return match;
}

export async function handleSetMatchPrediction(
	tournamentId: string,
	matchId: string,
	request: Request,
	env: TournamentPlayerEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const body = await parseJsonBody(request, PredictionPickSchema, cors);
	if (!body.ok) return body.response;
	const auth = await authedPredictor(env, request, cors);
	if (!auth.ok) return auth.response;
	const match = await predictableMatch(
		env,
		tournamentId,
		matchId,
		auth.userId,
		cors,
	);
	if (match instanceof Response) return match;
	const slotId = body.body.slot_id;
	if (slotId !== match.slot_a_id && slotId !== match.slot_b_id) {
		return errorResponse(
			"Pick one of the two players in this match",
			400,
			cors,
			"SLOT_NOT_IN_MATCH",
		);
	}
	const slots = await loadSlots(env, tournamentId);
	const [a, b] = matchSeats(match, new Map(slots.map((s) => [s.slot_id, s])));
	const write = await env.SHARE_DB.prepare(
		`INSERT INTO tournament_predictions
		   (match_id, user_id, tournament_id, picked_slot_id,
		    slot_a_user_id, slot_a_username, slot_b_user_id, slot_b_username)
		 SELECT ?, ?, ?, ?, ?, ?, ?, ?
		 WHERE ${OPEN_AS_READ}
		 ON CONFLICT (match_id, user_id) DO UPDATE SET
		   picked_slot_id = excluded.picked_slot_id,
		   slot_a_user_id = excluded.slot_a_user_id,
		   slot_a_username = excluded.slot_a_username,
		   slot_b_user_id = excluded.slot_b_user_id,
		   slot_b_username = excluded.slot_b_username,
		   updated_at = datetime('now')`,
	)
		.bind(
			matchId,
			auth.userId,
			tournamentId,
			slotId,
			a.user_id,
			a.username,
			b?.user_id ?? null,
			b?.username ?? null,
			matchId,
			match.prediction_lock_at,
		)
		.run();
	if (write.meta.changes === 0) return matchPicksClosed(cors);
	await recordPredictionWrite(env, auth.userId);
	return new Response(null, { status: 204, headers: cors });
}

export async function handleDeleteMatchPrediction(
	tournamentId: string,
	matchId: string,
	request: Request,
	env: TournamentPlayerEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const auth = await authedPredictor(env, request, cors);
	if (!auth.ok) return auth.response;
	const match = await predictableMatch(
		env,
		tournamentId,
		matchId,
		auth.userId,
		cors,
	);
	if (match instanceof Response) return match;
	const write = await env.SHARE_DB.prepare(
		`DELETE FROM tournament_predictions
		 WHERE match_id = ? AND user_id = ? AND ${OPEN_AS_READ}`,
	)
		.bind(matchId, auth.userId, matchId, match.prediction_lock_at)
		.run();
	if (write.meta.changes === 0 && !(await openAsRead(env, match))) {
		return matchPicksClosed(cors);
	}
	await recordPredictionWrite(env, auth.userId);
	return new Response(null, { status: 204, headers: cors });
}

// The tournament's championship view for a champion-pick write, and the
// match whose lock closes the pick (championCloser). Refused once the pick has
// closed.
async function openChampionView(
	env: TournamentPlayerEnv,
	tournamentId: string,
	cors: Record<string, string>,
): Promise<{ view: ChampionshipView; closer: MatchRow } | Response> {
	const tournament = await loadTournamentById(env, tournamentId);
	if (!tournament) return tournamentNotFound(cors);
	const [slots, rounds, matches] = await Promise.all([
		loadSlots(env, tournamentId),
		loadRounds(env, tournamentId),
		loadMatches(env, tournamentId),
	]);
	const view = championshipView(tournament, slots, rounds, matches);
	const closer = championCloser(tournament, view, Date.now());
	if (closer == null) return championPicksClosed(cors);
	return { view, closer };
}

export async function handleSetChampionPrediction(
	tournamentId: string,
	request: Request,
	env: TournamentPlayerEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const body = await parseJsonBody(request, PredictionPickSchema, cors);
	if (!body.ok) return body.response;
	const auth = await authedPredictor(env, request, cors);
	if (!auth.ok) return auth.response;
	const opened = await openChampionView(env, tournamentId, cors);
	if (opened instanceof Response) return opened;
	const { view, closer } = opened;
	const slot = view.slotById.get(body.body.slot_id);
	if (
		!slot ||
		slot.phase !== "championship" ||
		slot.withdrawn_at != null ||
		eliminatedSlotIds(view).has(slot.slot_id)
	) {
		return errorResponse(
			"Pick a player who is still in the championship",
			400,
			cors,
			"SLOT_NOT_ELIGIBLE",
		);
	}
	// Guarded on the match whose lock closes the pick, as openChampionView read it.
	const write = await env.SHARE_DB.prepare(
		`INSERT INTO tournament_champion_predictions
		   (tournament_id, user_id, picked_slot_id, picked_user_id, picked_username)
		 SELECT ?, ?, ?, ?, ?
		 WHERE ${OPEN_AS_READ}
		 ON CONFLICT (tournament_id, user_id) DO UPDATE SET
		   picked_slot_id = excluded.picked_slot_id,
		   picked_user_id = excluded.picked_user_id,
		   picked_username = excluded.picked_username,
		   updated_at = datetime('now')`,
	)
		.bind(
			tournamentId,
			auth.userId,
			slot.slot_id,
			slot.user_id,
			slot.discord_username,
			closer.match_id,
			closer.prediction_lock_at,
		)
		.run();
	if (write.meta.changes === 0) return championPicksClosed(cors);
	await recordPredictionWrite(env, auth.userId);
	return new Response(null, { status: 204, headers: cors });
}

export async function handleDeleteChampionPrediction(
	tournamentId: string,
	request: Request,
	env: TournamentPlayerEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const auth = await authedPredictor(env, request, cors);
	if (!auth.ok) return auth.response;
	const opened = await openChampionView(env, tournamentId, cors);
	if (opened instanceof Response) return opened;
	const { closer } = opened;
	const write = await env.SHARE_DB.prepare(
		`DELETE FROM tournament_champion_predictions
		 WHERE tournament_id = ? AND user_id = ? AND ${OPEN_AS_READ}`,
	)
		.bind(tournamentId, auth.userId, closer.match_id, closer.prediction_lock_at)
		.run();
	if (write.meta.changes === 0 && !(await openAsRead(env, closer))) {
		return championPicksClosed(cors);
	}
	await recordPredictionWrite(env, auth.userId);
	return new Response(null, { status: 204, headers: cors });
}
