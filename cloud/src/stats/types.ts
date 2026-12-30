// ChartBundle — the single JSON payload returned by the stats endpoint.
//
//   GET /v1/users/:user_id/stats — user corpus (their own saves; visitor
//     view restricted to is_public=1)
//
// One bundle covers all ~22 v1 charts. The frontend treats each named
// field as an opaque slice for its chart's ECharts option builder. Adding
// a chart means: add a field here, populate it in aggregate.ts, write
// the option builder under src/lib/stats/charts/.

// A bundle field is `null` when the corpus has no data for it; the
// frontend renders an empty-state card instead of the chart.
export type Nullable<T> = T | null;

// Per-turn distribution band for one yield series. Each array is aligned
// to `yieldCurves.turns`; an entry is null when no game has a value at
// that turn.
export interface YieldBand {
	p25: Array<Nullable<number>>;
	p50: Array<Nullable<number>>;
	p75: Array<Nullable<number>>;
}

// One cohort's per-turn yield curves, indexed against the shared `turns`
// axis of the yieldCurves block it belongs to. A cohort with no sample at
// a given turn carries nulls there, so every cohort stays index-aligned.
export interface YieldCohort {
	counts: number[];
	series: Record<
		string,
		{
			rate: YieldBand;
			cumulative: YieldBand;
		}
	>;
}

import type { UnitClass } from "../../../src/lib/game-detail/unit-class";
import type { FamilyKeeps } from "./family-keeps";

// One turn band of the leader-archetype distribution. Every magnitude is a
// COUNT OF LEADERS, banded by the turn each took the throne, so a leader is in
// exactly one band and the three bands sum to the whole.
export interface LeaderArchetypeBand {
	// Inclusive turn bounds. `to` is null on the open-ended last band.
	from: number;
	to: Nullable<number>;
	// Distinct focal games that ran as far as `from`. The first band's is every
	// game, which is what a later band's is read against: a corpus where a
	// third of games end before turn 71 describes that band from the two thirds
	// that didn't, and the panel prints that beside the chart.
	games: number;
	// Leaders who took the throne inside the band across every focal seat,
	// archetype or not. `leaders` minus what `rows` sums to is the part no
	// archetype could be credited for, which is why that part is not a field of
	// its own.
	leaders: number;
	rows: Array<{
		archetype: string;
		// Leaders of this archetype who took the throne inside the band.
		leaders: number;
		// Of those, the ones whose seat went on to win the game — the bar's
		// wins/losses split, in the same unit as its length.
		wins: number;
		rate: number;
	}>;
}

// A seat's place in the turn order, as the Turn order tab and Explore read it:
// first and last exist in every game, and every seat between them is one
// value. turnOrderPositionSql (cloud/src/games-scope.ts) spells it.
export type TurnOrderPosition = "first" | "between" | "last";

// One cell of the turn-order outcome table: the focal seats of decided games
// that share a composition, a turn style and a position.
//
// Cells rather than one row per position, because the tab's composition
// selector and its turn-style dropdown recombine them: a row is the sum of the
// cells its selection keeps, so every combination is answered from the bundle
// without a fetch.
export interface TurnOrderCell {
	// The roster composition (COMPOSITION_GAME_IDS_SQL, games-scope.ts). A game
	// that matches none — two humans and any AI — is in no cell.
	composition: Exclude<GlobalSlice, "all">;
	// `games.turn_style`, verbatim; null where the blob recorded none.
	turn_style: Nullable<string>;
	position: TurnOrderPosition;
	// Focal seats in the cell — one per game for the uploader corpus, one per
	// human seat at that position for the others.
	games: number;
	wins: number;
	// `wins` split by the game's victory type, so the keys sum to `wins`.
	victories: Record<string, number>;
}

export interface ChartBundleMeta {
	// Number of games actually aggregated (after visibility / game-type
	// filtering). The signal for whole-bundle "no data yet" empty states.
	game_count: number;
	// Echoed back so the frontend can verify it's rendering data built
	// against the same parser version it expects.
	parser_version: string;
}

// Summary tiles common to both corpora — pure per-game facts that survive the
// focal widening unchanged.
//
// avg_total_turns is `turnLength.mean` under its original name. Both are
// served, and buildTurnLength computes it once — the field predates the Game
// length tab and the design docs that inventory the bundle still call it by
// this name (global-stats-design §8, tournament-stats-design §6), so it keeps
// it rather than moving and breaking a reader we can't see.
export interface ChartBundleSummaryCore {
	total_games: number;
	avg_total_turns: Nullable<number>;
}

// Width of one game-length histogram bucket, in turns. Server-side because the
// bucketing and the frontend's bucket labels are the same fact: a panel that
// spelled the width itself could disagree with the buckets it is labelling.
//
// 20 turns is read off the corpus: the public duel slice spans 4–180, which is
// 10 buckets with a clear mode (249 of 762 games at 60–79), and the narrowest
// corpus a surface renders — one tournament, 102 games over 31–180 — still
// gets 9. A finer bucket turns that one into noise; a coarser one flattens the
// mode out of the wide corpus.
export const TURN_LENGTH_BUCKET = 20;

// The corpus's game-length distribution, over its *distinct* games — turn
// count is a per-game fact and the aggregator's rows are per seat, so a duel's
// 72 turns arrive twice and are deduped before any of this is computed.
//
// Order statistics and the histogram both, because they answer different
// halves of one question and neither derives from the other. `min`/`max` are
// single games — the public corpus's shortest duel is a real 4-turn NETWORK
// rush, not a bad row — where `p25`/`median`/`p75` are where the mass sits
// (56/73/90 for that same corpus). The histogram is the shape behind both.
export interface TurnLengthStats {
	// Distinct games behind every number here, and the histogram's denominator.
	// Not always summary.total_games: that counts the resolved corpus, where
	// this counts the games that produced a seat row — the same denominator
	// avg_total_turns has always divided by.
	games: number;
	min: number;
	p25: number;
	median: number;
	mean: number;
	p75: number;
	max: number;
	// Echoed from TURN_LENGTH_BUCKET so a cached bundle carries the width its
	// own buckets were cut at, rather than the width the reader was deployed
	// with — the two come apart for a TTL every time that constant changes.
	bucket_turns: number;
	// Contiguous buckets from the one holding `min` to the one holding `max`.
	// An interior bucket with no game keeps its zero: the gap is part of the
	// distribution's shape, and dropping it would draw a thin corpus as a
	// continuous run of adjacent bars it isn't.
	histogram: Array<{ start: number; count: number }>;
}

// User-corpus summary. Adds the "most X" tiles, which assume one focal player
// per game — they degrade into "most-played across all participants" once the
// corpus widens to all humans, so tournament-scope bundles (ChartBundleCore)
// omit them (replaced by tournament-native summary tiles).
export interface ChartBundleSummary extends ChartBundleSummaryCore {
	top_nation: Nullable<{ nation: string; count: number }>;
	top_archetype: Nullable<{ archetype: string; count: number }>;
}

// The chart-fields core: every field whose aggregation is correct over either
// the uploader-only (user) or all-humans (tournament) focal set. Every bundle
// endpoint returns at least this shape. The user endpoint returns ChartBundle,
// which extends it with the Overview fields that only make sense
// one-focal-per-game.
export interface ChartBundleCore {
	meta: ChartBundleMeta;

	// Which families this corpus keeps, overall and per nation. See
	// stats/family-keeps — the null is the pool's chance level, not zero, so
	// every row carries the baseline it is measured against.
	familyKeeps: FamilyKeeps;

	// --- Summary -----------------------------------------------------
	summary: ChartBundleSummaryCore;

	// --- Game length -------------------------------------------------
	// How long this corpus's games ran. Null when no in-scope game produced a
	// seat row — no distribution rather than an empty one, which is also what
	// makes every number inside it non-nullable.
	turnLength: Nullable<TurnLengthStats>;

	// Games played per nation (the focal players' picks), for the
	// games-by-nation bar. Same buckets as nationWinRate.
	nations: Array<{ nation: string; games_played: number }>;

	// --- Nations -----------------------------------------------------
	nationWinRate: Array<{
		nation: string;
		games: number;
		wins: number;
		rate: number;
	}>;

	nationAvgPoints: Array<{
		nation: string;
		games: number;
		avg_points: number;
	}>;

	// --- Leaders -----------------------------------------------------
	// The focal players' starting leaders — the character who first held the
	// throne — split into the two things the game rolls for them: their
	// archetype (exactly one each) and the personality traits they begin with
	// (zero or more, archetype excluded). `games` is the distribution, `wins`
	// the outcome, so one wins/games bar answers both.
	//
	// Read per row, not in aggregate: over an all-humans corpus the overall
	// rate is ~50% by construction (a 1v1 contributes one winner and one
	// loser), so the signal is how far a given archetype/trait sits from that.
	startingArchetypeWinRate: Array<{
		archetype: string;
		games: number;
		wins: number;
		rate: number;
	}>;

	startingTraitWinRate: Array<{
		trait: string;
		games: number;
		wins: number;
		rate: number;
	}>;

	// Archetypes of EVERY leader the focal seats had, not just the starting
	// one, cut into three turn bands by when each took the throne. The
	// reasoning and the band edges are in stats/leader-reigns.ts; this is its
	// wire shape.
	//
	// Always three entries, in turn order, even over a corpus that reaches none
	// of them: an absent band and an empty one make the same claim. The panel's
	// All-turns cut is their sum, so there is no fourth entry to drift.
	leaderArchetypes: LeaderArchetypeBand[];

	// --- Wonders -----------------------------------------------------
	// Per wonder: how many games the focal players built it in, how often it was
	// built before another wonder of its culture level, the builders' win rate,
	// and the turns it was built on.
	//
	// `eligible` counts games that cleared all three gates: the wonder was in the
	// game's enabled pool (Old World enables only a subset per game), a focal
	// player reached its culture prereq (read off best_culture_level) or built a
	// wonder of that level, and no non-human had already built it. Games
	// parsed before 2.12.0 have no pool, so they are left out.
	//
	// `eligible` is null when the wonder wasn't available in any game with a pool,
	// such as one built only in games parsed before 2.12.0. It is zero when the
	// wonder was available and nobody reached its level. `built` is also a count of
	// games, because a wonder can only be built once per game.
	//
	// `first_rate` is how often the wonder came first when compared with another
	// open wonder of its culture level (see wonder-order.ts). `first_games` is the
	// number of games with a comparison. `first_rate` is null when there are none.
	//
	// `wins` counts builders who went on to win, `win_rate` their share (null
	// when nobody built it). median/p25/p75 are likewise null then. Each
	// low/high pair is a 95% range, and it is null when its rate is null.
	// culture_prereq is included so the panel can group by culture level without
	// baking the table again.
	wonderStats: Array<{
		wonder: string;
		culture_prereq: Nullable<string>;
		eligible: Nullable<number>;
		built: number;
		first_games: number;
		first_rate: Nullable<number>;
		first_low: Nullable<number>;
		first_high: Nullable<number>;
		wins: number;
		win_rate: Nullable<number>;
		win_low: Nullable<number>;
		win_high: Nullable<number>;
		median_turn: Nullable<number>;
		p25_turn: Nullable<number>;
		p75_turn: Nullable<number>;
	}>;

	// --- Families ----------------------------------------------------
	// The family class holding each focal player's capital, with how those
	// games ended. Distinct from familyByNation: that asks whether a class was
	// among the player's three, this asks which one ran the city the early
	// bonuses compound through. Over an all-humans corpus the overall rate is
	// ~50% by construction, so the signal is a class's deviation from it.
	capitalFamilyWinRate: Array<{
		family_class: string;
		games: number;
		wins: number;
		rate: number;
	}>;

	// Per (nation, class): games where the player picked that class for
	// that nation, and how many they won. The frontend derives pick rate
	// (count ÷ nation games) and win rate (wins ÷ count) per nation.
	familyByNation: Array<{
		nation: string;
		class: string;
		count: number;
		wins: number;
		// Mean share of the player's end-of-game cities this class held. The
		// denominator counts only cities that carry a family — a city with no
		// family_class is skipped on both sides of the ratio — so it is a
		// narrower base than player_summaries.cities_total, which counts every
		// city matching the player's owner_nation. Null when no in-scope player
		// has city data for it: older blobs carry no family on their cities.
		avg_share: Nullable<number>;
		// Picks behind avg_share (those with city data) — the mean's own sample,
		// which the frontend weights by when recombining across nations.
		share_samples: number;
		// Picks where this class was the player's 1st / 2nd / 3rd family, ranked
		// by when its first city was founded. Sums to at most `count` — a pick
		// with no founding data contributes to none of them.
		slot_counts: [number, number, number];
	}>;

	// --- Yields ------------------------------------------------------
	// Per-turn yield distributions across the corpus's focal-player rows.
	// The frontend renders one chart per series (median line + P25–P75
	// band); all series share the `turns` x-axis. `counts[i]` is the number
	// of games contributing at `turns[i]` (the sample size, which thins out
	// in the late game). Each series carries both the per-turn rate and the
	// cumulative band; for the stock series (military_power, legitimacy)
	// `cumulative` mirrors `rate`.
	//
	// `outcome` splits the same curves into winners and losers, both indexed
	// against the shared `turns`. It is restricted to games with a decided
	// winner: `is_winner` is NOT NULL DEFAULT FALSE, so an undecided game is
	// all-zeros and would otherwise land wholesale in the loser cohort. Null
	// when no in-corpus game has a winner row — nothing to split.
	yieldCurves: {
		turns: number[];
		counts: number[];
		series: Record<
			string,
			{
				rate: YieldBand;
				cumulative: YieldBand;
			}
		>;
		outcome: Nullable<{
			winners: YieldCohort;
			losers: YieldCohort;
		}>;
	};

	// --- Turn order --------------------------------------------------
	// How the focal seats fared by where they sat in the turn order, over
	// decided games only — an undecided game's all-zero is_winner would read as
	// a clean sweep of losses. A seat with no position (a
	// TURNSTYLE_SIMULTANEOUS game, or one whose blob cannot say) is in no
	// cell. Built by buildTurnOrder (stats/turn-order.ts).
	turnOrder: TurnOrderCell[];

	// --- Laws --------------------------------------------------------
	// Per (nation, law) with an extra "__all__" aggregate row per law
	// (frontend ALL_NATIONS), like the tech charts.
	lawTiming: Array<{
		nation: string;
		law: string;
		median_turn: number;
		p25_turn: Nullable<number>;
		p75_turn: Nullable<number>;
		count: number;
	}>;

	// Opening laws per nation: the first law a player enacted in each of its
	// first four law classes, as an order-insensitive set (laws sorted),
	// grouped by nation. count = players
	// who opened with exactly that set. Excludes succession laws; includes
	// turn-1 laws (the four track the in-game unit-unlock breakpoint).
	openingLaws: Array<{
		nation: string;
		laws: string[];
		count: number;
	}>;

	// --- Cities ------------------------------------------------------
	// Win rate bucketed by 5th-city founding turn (expansion speed).
	expansionWinRate: Array<{
		bucket: string;
		games: number;
		wins: number;
		rate: number;
	}>;

	// --- Tech --------------------------------------------------------
	// Broken down by the player's nation, with an extra "__all__" aggregate
	// row per tech (frontend ALL_NATIONS) so "all" needs no median recombining.
	// The first tech each player researches (post turn 1).
	techFirst: Array<{
		nation: string;
		tech: string;
		count: number;
	}>;

	techTiming: Array<{
		nation: string;
		tech: string;
		median_turn: number;
		count: number;
	}>;

	// Per tech card, bonus cards included: how often the focal players took it
	// when it was in their hand. `drawn` counts hands and `taken` the ones it was
	// taken from. Only hands that led to a finished tech are in the save, so a
	// hand a Scholar leader redrew and a player's last hand are not counted.
	// `low` and `high` are the 95% range of `rate`. `seats` counts the player-
	// games that were offered the card, and `seats_taken` the ones that took it.
	// `median_turn` is the turn those player-games finished the tech on. A game
	// both players uploaded counts once. Games whose save has no record of the
	// hands are left out. There are no per-nation rows, because a single nation
	// has too few hands for most cards.
	techPicks: Array<{
		tech: string;
		drawn: number;
		taken: number;
		rate: number;
		low: Nullable<number>;
		high: Nullable<number>;
		seats: number;
		seats_taken: number;
		median_turn: Nullable<number>;
	}>;

	// Per class of military unit: how many of the focal players' units had each
	// promotion, and how many seats had such a unit. A unit counts only for the last
	// promotion it took in a series like Combat I, II and III (see migration 0073).
	// Only units on the map at the end of the game are counted. A promotion no unit
	// had is not listed. A game both players uploaded counts once.
	promotionPicks: Array<{
		unit_class: UnitClass;
		promotions: Array<{
			promotion: string;
			units: number;
			seats: number;
		}>;
	}>;

	// Per common military unit: `seats` is how many focal seats had its tech,
	// `seats_built` how many of those trained the unit, and `units` how many they
	// trained in total. A seat whose trained units are not known is not counted.
	// Nations' own units and the Militia have no tech and are not listed. A game both players
	// uploaded counts once.
	unitsBuilt: Array<{
		unit_type: string;
		seats: number;
		seats_built: number;
		units: number;
	}>;
}

// The user-corpus bundle: the core plus the Overview fields that assume one
// focal player per game (the uploader's own result). A ChartBundle is a
// structural subtype of ChartBundleCore — no discriminant field, so a builder
// typed against the core renders either shape.
export interface ChartBundle extends ChartBundleCore {
	// Narrows the core summary to include the user-only "most X" tiles.
	summary: ChartBundleSummary;

	// --- Overview ----------------------------------------------------
	// Folded from the retired standalone /v1/stats endpoint. Win rate over
	// games with a known outcome (the uploader's own result);
	// games_with_outcome excludes observer-mode uploads. Both assume one self
	// row per game, so they're user-only (a 1v1 tournament corpus would read
	// ~50% by construction with a doubled game count).
	win_rate: Nullable<number>;
	games_with_outcome: number;

	// One entry per in-scope game with a save_date, for the Overview tab's
	// calendar heatmap. nation falls back to the first human when user_nation
	// is null (matching the games-list COALESCE). The id + title inputs let a
	// calendar cell link through to the game page; the frontend titles each
	// game with formatStoredGameTitle (nation = user_nation).
	//
	// Per-game rather than per-focal-seat, so it would aggregate correctly over
	// either focal set — it sits here because nothing outside the profile
	// Overview tab renders it, not because the all-humans reading is wrong. A
	// calendar of every save on the site is not a chart, and it is the one
	// field whose size grows with the corpus rather than with the turn axis,
	// which is what decided its home (global-stats design §8.1). The tournament
	// page never rendered it either, which is the question tournament-stats
	// design §6 left open.
	save_dates: Array<{
		date: string;
		nation: string | null;
		game_id: string;
		game_name: string | null;
		display_name: string | null;
		total_turns: number;
	}>;
}

// The records payload — its own cached entry beside the bundle, not a field on
// it. The rows are ~60-70 KB gzipped on top of a 154 KB bundle, paid on every
// stats request on every surface, and only one tab reads them; they are
// fetched when that tab opens instead.
//
// Computed in the same pass as the yield bands (stats/aggregate.ts), so a miss
// on either key builds both and writes both — the split is in what is stored
// and shipped, not in what is queried.
export interface RecordsBundle {
	// The leaderboard behind the yield bands: per series, the top few seats on
	// each board. Keyed series → board → rows, where a board is "peak" (the
	// best turn of the game), "final" (the last turn) or "t20" / "t40" / "t60"
	// / "t80" / "t100" (the value at a fixed checkpoint — the only
	// length-blind comparisons of the seven).
	//
	// A cumulative series is keyed "<series>:cum", and means one of two things
	// depending on whether the series is ever spent. Which is which is one
	// exported list — the `cumulative` field on YIELD_SERIES
	// (src/lib/stats/charts/yields.ts), which is also what labels the card —
	// and is deliberately not restated here. Levels (military_power,
	// legitimacy) have no cumulative column and so get no ":cum" key at all.
	//
	// One row per match per seat: the two uploads of a duel are collapsed on
	// the save's own xml_game_id before anything is ranked.
	records: Record<
		string,
		Record<
			string,
			Array<{
				game_id: string;
				player_index: number;
				turn: number;
				value: number;
			}>
		>
	>;

	// Identity for the games appearing in `records`, as a lookup rather than
	// repeated on every row: one game commonly holds several records, and the
	// rows outnumber the games several times over.
	//
	// `seats` carries the record holders and nobody else. A row names the seat
	// that posted the number, so an FFA's other five players and a
	// single-player game's AI are payload no reader has a use for.
	//
	// Per seat: the nation and the handle the SAVE records — the same pair
	// every public game page already prints. Never online_id, which is the
	// platform identifier the share blob strips for anonymous viewers, and
	// never discord_id or username, which stay in D1 metadata.
	recordGames: Record<
		string,
		{
			turns: number;
			seats: Record<number, { nation: string | null; name: string | null }>;
		}
	>;

	// Seats each board could draw on. The late checkpoints are a fraction of
	// the corpus (T100 is ~18% of it), and a board that doesn't say so reads as
	// a record over everyone.
	recordCounts: Record<string, number>;
}

// The single scope selection for the user corpus — one mutually-exclusive
// slice of a user's library, presented as one dropdown. "all" = entire
// library; "public" = the is_public=1 subset; "vs_ai" / "mp" /
// "tournament" = derived game-type buckets (they partition the library);
// a number = a stored collection_id.
export type UserScope =
	"all" | "public" | "vs_ai" | "mp" | "tournament" | "challenge" | number;

// The single slice selection for the global corpus — one composition of the
// player roster, the /stats sibling of UserScope's game-type buckets. "all" is
// every public game rather than the union of the other three: a game with two
// humans and any AI at all matches no composition, so it appears only there.
// The predicates live in games-scope.ts.
export type GlobalSlice = "all" | "duel" | "ffa" | "single_player";

// How recently a game was PLAYED (games.save_date), ANDed with the slice.
// "all" applies no window and is the default.
export type GlobalPeriod = "all" | "12m" | "6m";

// Visibility scope for user corpus — owner sees private+public, others
// see public only. Embedded in the cache key.
export type UserStatsScope = "self" | "public";
