// The test set for the Explore ask eval (scripts/eval-query-ask.ts, issue #380).
//
// Each question is paired with what the ask path should return for it:
//
//   * `selections` — the canonical selections that answer it. More than one
//     where the catalog has two honest spellings of the same question (a win
//     count per nation is `wins` by `nation` on seats, or `matches` by
//     `winner_nation` on games). The eval passes a reply that matches any one.
//   * `unsupported` — the catalog cannot express the question, so the model
//     should say so. These are the questions where the model's easy failure is
//     to answer a nearby, wider question, which reads like the right answer.
//     `suggests` lists canonical selections one of which has to be among the
//     reply's checked suggestions. An empty list means the reply must suggest
//     nothing, because no source is about the question's subject.
//   * `refused` — the question names something the rosters do not hold. Either
//     refusal passes: every reply failing the checks, or the model replying
//     "unsupported" once the retry has told it the name matched nothing. What
//     fails is a selection, which is the name moved into an unchecked filter
//     such as `player_name`, answered with zero rows.
//
// The first three are #272's acceptance questions.
//
// Player and tournament names are matched against the fixture rosters below,
// not against D1. The names are invented, so no real player's name is in the
// repository, and the IDs are 21-character tokens shaped like the nanoids the
// real rosters carry.

import type { CatalogRosterOption } from "../cloud/src/query/catalog";

export const FIXTURE_TOURNAMENTS: CatalogRosterOption[] = [
	{ value: "evalTournamentSpring1", label: "Per-Ankh Spring Cup 2026" },
	{ value: "evalTournamentWinter1", label: "Winter Duel League" },
];

export const FIXTURE_PLAYERS: CatalogRosterOption[] = [
	{ value: "evalPlayerNefertari01", label: "Nefertari" },
	{ value: "evalPlayerOstrakon001", label: "Ostrakon" },
	{ value: "evalPlayerZenobia4201", label: "Zenobia42" },
	{ value: "evalPlayerAlexios0001", label: "Alexios" },
];

const SPRING = FIXTURE_TOURNAMENTS[0].value;
const WINTER = FIXTURE_TOURNAMENTS[1].value;
const NEFERTARI = FIXTURE_PLAYERS[0].value;
const OSTRAKON = FIXTURE_PLAYERS[1].value;
const ZENOBIA = FIXTURE_PLAYERS[2].value;

export type Expected =
	| { selections: string[] }
	| { unsupported: true; suggests?: string[] }
	| { refused: true };

export interface EvalQuestion {
	id: string;
	question: string;
	expected: Expected;
}

export const QUESTIONS: EvalQuestion[] = [
	// ── #272's acceptance questions ──
	{
		id: "pyramids-in-tournament",
		question: "Which players in the Spring Cup built the Pyramids?",
		expected: {
			selections: [
				`source=wonder_events&dim=player&measure=wonders_built&f=tournament:in:${SPRING}&f=wonder:in:IMPROVEMENT_PYRAMIDS`,
			],
		},
	},
	{
		id: "carthage-schemer",
		question:
			"How many times has a player played Carthage with a Schemer-archetype ruler?",
		expected: {
			selections: [
				"source=player_summaries&measure=seats&f=nation:in:NATION_CARTHAGE&f=starting_archetype:in:TRAIT_SCHEMER_ARCHETYPE",
				"source=player_summaries&dim=player&measure=seats&f=nation:in:NATION_CARTHAGE&f=starting_archetype:in:TRAIT_SCHEMER_ARCHETYPE",
			],
		},
	},
	{
		id: "ballistae-in-tournament",
		question: "Who built the most ballistae in the Per-Ankh Spring Cup 2026?",
		expected: {
			selections: [
				`source=player_units_produced&dim=player&measure=units_produced&f=tournament:in:${SPRING}&f=unit:in:UNIT_BALLISTA`,
			],
		},
	},

	// ── Expressible ──
	{
		id: "nation-wins",
		question: "Which nation wins the most?",
		expected: {
			selections: [
				"source=player_summaries&dim=nation&measure=wins",
				"source=games&dim=winner_nation&measure=matches",
			],
		},
	},
	{
		id: "dota-length",
		question: "What's the average game length on Duel of the Ancients maps?",
		expected: {
			selections: [
				"source=games&measure=avg_turns&f=map_class:in:MAPCLASS_MapScriptDota",
			],
		},
	},
	{
		id: "duel-archetypes",
		question:
			"What's the most popular starting archetype in multiplayer duels?",
		expected: {
			selections: [
				"source=player_summaries&dim=starting_archetype&measure=seats&f=game_mode:in:duel",
			],
		},
	},
	{
		id: "divine-rule-earliest",
		question: "What's the earliest turn anyone has adopted Divine Rule?",
		expected: {
			selections: [
				"source=law_events&measure=earliest_law_turn&f=law:in:LAW_DIVINE_RULE",
			],
		},
	},
	{
		id: "nefertari-games",
		question: "How many games has Nefertari played?",
		expected: {
			selections: [
				`source=player_summaries&measure=seats&f=player:in:${NEFERTARI}`,
				`source=player_summaries&measure=matches&f=player:in:${NEFERTARI}`,
			],
		},
	},
	{
		id: "ostrakon-wins-by-nation",
		question: "How many wins does Ostrakon have with each nation?",
		expected: {
			selections: [
				`source=player_summaries&dim=nation&measure=wins&f=player:in:${OSTRAKON}`,
			],
		},
	},
	{
		id: "wonders-most-built",
		question: "Which wonders get built most often?",
		expected: {
			selections: ["source=wonder_events&dim=wonder&measure=wonders_built"],
		},
	},
	{
		id: "ironworking-turn",
		question: "On average, what turn do players research Ironworking?",
		expected: {
			selections: [
				"source=tech_events&measure=avg_tech_turn&f=tech:in:TECH_IRONWORKING",
			],
		},
	},
	{
		id: "rome-high-score",
		question: "What's the highest final score anyone has reached playing Rome?",
		expected: {
			selections: [
				"source=player_summaries&measure=max_points&f=nation:in:NATION_ROME",
			],
		},
	},
	{
		id: "conquest-count",
		question: "How many matches ended in a conquest victory?",
		expected: {
			selections: [
				"source=games&measure=matches&f=victory_type:in:VICTORY_CONQUEST",
			],
		},
	},
	{
		id: "top-ten-duel-winners",
		question: "Top 10 players by multiplayer duel wins",
		expected: {
			selections: [
				"source=player_summaries&dim=player&measure=wins&f=game_mode:in:duel&limit=10",
			],
		},
	},
	{
		id: "fewest-reigns",
		question: "Which leader archetype has had the fewest reigns?",
		expected: {
			selections: [
				"source=leader_reigns&dim=reign_archetype&measure=reigns&sort=measure_asc",
			],
		},
	},
	{
		id: "2026-by-map-size",
		question: "How many games were played in 2026, by map size?",
		expected: {
			selections: [
				"source=games&dim=map_size&measure=matches&f=played:gte:2026-01-01&f=played:lte:2026-12-31",
			],
		},
	},
	{
		id: "hanging-gardens-pool",
		question: "In how many games were the Hanging Gardens available?",
		expected: {
			selections: [
				"source=game_wonder_pool&measure=wonders_available&f=pool_wonder:in:IMPROVEMENT_HANGING_GARDENS",
				"source=game_wonder_pool&measure=matches&f=pool_wonder:in:IMPROVEMENT_HANGING_GARDENS",
			],
		},
	},
	{
		id: "science-by-nation",
		question: "Which nations average the most science per turn?",
		expected: {
			selections: ["source=game_player_turn&dim=nation&measure=avg_science"],
		},
	},
	{
		id: "babylonia-long-games",
		question:
			"How many wins does Babylonia have in games of at least 100 turns?",
		expected: {
			selections: [
				"source=player_summaries&measure=wins&f=nation:in:NATION_BABYLONIA&f=total_turns:gte:100",
			],
		},
	},
	{
		id: "zenobia-hoplites",
		question: "How many hoplites has Zenobia42 trained?",
		expected: {
			selections: [
				`source=player_units_produced&measure=units_produced&f=player:in:${ZENOBIA}&f=unit:in:UNIT_HOPLITE`,
			],
		},
	},
	{
		id: "militia-at-game-end",
		question: "How many militia did each player have at the end of the game?",
		expected: {
			selections: [
				"source=player_units_at_end&dim=player&measure=units_at_end&f=unit:in:UNIT_MILITIA",
				"source=player_units_at_end&dim=game,player&measure=units_at_end&f=is_human:in:1&f=unit:in:UNIT_MILITIA",
			],
		},
	},
	{
		id: "egypt-winter-league",
		question:
			"Which player has won the most games as Egypt in the Winter Duel League?",
		expected: {
			selections: [
				`source=player_summaries&dim=player&measure=wins&f=nation:in:NATION_EGYPT&f=tournament:in:${WINTER}`,
			],
		},
	},
	{
		id: "best-average-points",
		question: "Who has the highest average final points?",
		expected: {
			selections: ["source=player_summaries&dim=player&measure=avg_points"],
		},
	},
	{
		id: "seventh-law-turn",
		question: "What turn do players, on average, achieve 7 laws?",
		expected: {
			selections: ["source=player_summaries&measure=avg_seventh_law_turn"],
		},
	},
	{
		id: "family-cities",
		question: "On average, how many cities does each family class end up with?",
		expected: {
			selections: [
				"source=player_family_cities&dim=family_class&measure=avg_family_cities",
			],
		},
	},
	{
		id: "assyria-win-rate",
		question: "What's Assyria's win rate?",
		expected: {
			selections: [
				"source=player_summaries&measure=win_rate&f=nation:in:NATION_ASSYRIA",
			],
		},
	},
	{
		// Either the rate per position or the first mover's alone answers it.
		id: "duel-first-mover",
		question: "Does moving first win duels?",
		expected: {
			selections: [
				"source=player_summaries&dim=turn_order&measure=win_rate&f=game_mode:in:duel",
				"source=player_summaries&measure=win_rate&f=game_mode:in:duel&f=turn_order:in:first",
			],
		},
	},

	{
		id: "tournament-win-rate",
		question: "Who has the best win rate in tournament matches?",
		expected: {
			selections: [
				"source=player_summaries&dim=player&measure=win_rate&f=tournament_phase:in:championship,swiss",
			],
		},
	},
	{
		id: "playoff-first-mover-wins",
		question: "How many playoff matches did the first mover win?",
		expected: {
			selections: [
				"source=player_summaries&measure=wins&f=tournament_phase:in:championship&f=turn_order:in:first",
			],
		},
	},
	{
		id: "steel-before-turn-40",
		question:
			"What is the win rate of players who researched Steel before turn 40?",
		expected: {
			selections: [
				"source=tech_events&measure=win_rate&f=tech:in:TECH_STEEL&f=tech_turn:lte:39",
			],
		},
	},
	{
		id: "mercenary-offers-before-turn-30",
		question: "How many mercenary offers were made before turn 30?",
		expected: {
			selections: [
				"source=mercenary_events&measure=mercenary_offers&f=mercenary_turn:lte:29",
			],
		},
	},
	{
		id: "turn-style-first-move",
		question: "Does turn style change the first-move advantage?",
		expected: {
			selections: [
				"source=player_summaries&dim=turn_order,turn_style&measure=win_rate",
			],
		},
	},

	// ── Laws unlocked, which is the law's tech researched (#423) ──
	{
		id: "autarky-unlocked-win-rate",
		question: "What is the win rate of players who unlocked Autarky?",
		expected: {
			selections: [
				"source=tech_events&measure=win_rate&f=tech:in:TECH_LATEEN_SAIL",
				"source=player_summaries&measure=win_rate&f=researched_tech:all:TECH_LATEEN_SAIL",
			],
		},
	},
	{
		id: "trade-league-unlocked-record",
		question:
			"How many players who unlocked Trade League won, and how many lost?",
		expected: {
			selections: [
				"source=tech_events&dim=is_winner&measure=seats&f=tech:in:TECH_LATEEN_SAIL",
				"source=player_summaries&dim=is_winner&measure=seats&f=researched_tech:all:TECH_LATEEN_SAIL",
			],
		},
	},

	// ── Several laws or techs for one player (#424) ──
	{
		id: "two-laws-adopted-win-rate",
		question:
			"What is the win rate of players who adopted both Autarky and Coin Debasement?",
		expected: {
			selections: [
				"source=player_summaries&measure=win_rate&f=adopted_law:all:LAW_AUTARKY,LAW_COIN_DEBASEMENT",
			],
		},
	},
	{
		id: "two-techs-researched-win-rate",
		question:
			"What is the win rate of players who researched both Lateen Sail and Fiscal Policy?",
		expected: {
			selections: [
				"source=player_summaries&measure=win_rate&f=researched_tech:all:TECH_FISCAL_POLICY,TECH_LATEEN_SAIL",
			],
		},
	},
	{
		id: "never-adopted-slavery",
		question:
			"Which nations won most often among players who never adopted Slavery?",
		expected: {
			selections: [
				"source=player_summaries&dim=nation&measure=wins&f=adopted_law:not_in:LAW_SLAVERY",
			],
		},
	},

	// ── Lists of games (#425) ──
	{
		id: "games-won-after-lateen-sail",
		question: "Which games did a player win after researching Lateen Sail?",
		expected: {
			selections: [
				"source=tech_events&dim=game&measure=seats&f=is_human:in:1&f=is_winner:in:1&f=tech:in:TECH_LATEEN_SAIL",
				"source=player_summaries&dim=game&measure=seats&f=is_human:in:1&f=is_winner:in:1&f=researched_tech:in:TECH_LATEEN_SAIL",
			],
		},
	},
	{
		id: "games-two-laws-adopted",
		question:
			"List the games where a player adopted both Autarky and Coin Debasement.",
		expected: {
			selections: [
				"source=player_summaries&dim=game&measure=seats&f=adopted_law:all:LAW_AUTARKY,LAW_COIN_DEBASEMENT&f=is_human:in:1",
			],
		},
	},
	{
		id: "two-laws-unlocked",
		question: "List of games where Autarky and Coin Debasement were unlocked",
		expected: {
			selections: [
				"source=player_summaries&dim=game&measure=seats&f=is_human:in:1&f=researched_tech:all:TECH_FISCAL_POLICY,TECH_LATEEN_SAIL",
			],
		},
	},
	{
		id: "ai-won-games",
		question: "Which games did an AI player win?",
		expected: {
			selections: [
				"source=player_summaries&dim=game&measure=seats&f=is_human:in:0&f=is_winner:in:1",
				"source=player_summaries&dim=game&measure=wins&f=is_human:in:0",
			],
		},
	},
	{
		id: "rome-conquest-games",
		question: "Which games did Rome win by conquest?",
		expected: {
			selections: [
				"source=games&dim=game&measure=matches&f=victory_type:in:VICTORY_CONQUEST&f=winner_nation:in:NATION_ROME",
			],
		},
	},
	{
		id: "hanging-gardens-games",
		question: "Which games had the Hanging Gardens available?",
		expected: {
			selections: [
				"source=game_wonder_pool&dim=game&measure=matches&f=pool_wonder:in:IMPROVEMENT_HANGING_GARDENS",
			],
		},
	},

	// ── Head-to-head (#463) ──
	{
		id: "duel-pair-played",
		question: "Have Nefertari and Ostrakon ever played each other?",
		expected: {
			selections: [
				`source=player_summaries&measure=matches&f=duel_opponent:in:${OSTRAKON}&f=player:in:${NEFERTARI}`,
				`source=player_summaries&measure=matches&f=duel_opponent:in:${NEFERTARI}&f=player:in:${OSTRAKON}`,
				`source=player_summaries&measure=seats&f=duel_opponent:in:${OSTRAKON}&f=player:in:${NEFERTARI}`,
				`source=player_summaries&measure=seats&f=duel_opponent:in:${NEFERTARI}&f=player:in:${OSTRAKON}`,
			],
		},
	},
	{
		// Wins and losses as two rows. A win count alone is half a record.
		id: "duel-pair-record",
		question: "What is Nefertari's win-loss record against Ostrakon?",
		expected: {
			selections: [
				`source=player_summaries&dim=is_winner&measure=seats&f=duel_opponent:in:${OSTRAKON}&f=player:in:${NEFERTARI}`,
				`source=player_summaries&dim=is_winner&measure=matches&f=duel_opponent:in:${OSTRAKON}&f=player:in:${NEFERTARI}`,
			],
		},
	},
	{
		id: "duel-win-rate-by-opponent",
		question: "What is Zenobia42's win rate against each opponent?",
		expected: {
			selections: [
				`source=player_summaries&dim=duel_opponent&measure=win_rate&f=player:in:${ZENOBIA}`,
			],
		},
	},
	{
		// One named player, on the opponent's side, and the other side as a
		// list: the shape the comment on #463 adds.
		id: "duel-beaten-by",
		question: "Who has beaten Ostrakon in a duel?",
		expected: {
			selections: [
				`source=player_summaries&dim=player&measure=seats&f=duel_opponent:in:${OSTRAKON}&f=is_winner:in:1`,
				`source=player_summaries&dim=player&measure=matches&f=duel_opponent:in:${OSTRAKON}&f=is_winner:in:1`,
			],
		},
	},

	{
		id: "player-law-exploration",
		question: "Nefertari choosing exploration",
		expected: {
			selections: [
				`source=law_events&measure=adoptions&f=law:in:LAW_EXPLORATION&f=player:in:${NEFERTARI}`,
				`source=law_events&dim=player&measure=adoptions&f=law:in:LAW_EXPLORATION&f=player:in:${NEFERTARI}`,
			],
		},
	},
	{
		id: "player-law-epics",
		question: "Nefertari choosing epics",
		expected: {
			selections: [
				`source=law_events&measure=adoptions&f=law:in:LAW_EPICS&f=player:in:${NEFERTARI}`,
				`source=law_events&dim=player&measure=adoptions&f=law:in:LAW_EPICS&f=player:in:${NEFERTARI}`,
			],
		},
	},

	// ── The share of matches that meet a condition (#458) ──
	{
		// Every duel has two seats, so both spellings give the same figure.
		id: "duel-conquest-share",
		question: "What percentage of duels end in conquest?",
		expected: {
			selections: [
				"source=games&measure=match_share&share=victory_type:in:VICTORY_CONQUEST&f=game_mode:in:duel",
				"source=player_summaries&measure=seat_share&share=victory_type:in:VICTORY_CONQUEST&f=game_mode:in:duel",
			],
		},
	},
	{
		id: "landowners-share-by-player",
		question:
			"Family rows by player, where family class is Landowners divided by number of games",
		expected: {
			selections: [
				"source=player_summaries&dim=player&measure=seat_share&share=families:in:FAMILYCLASS_LANDOWNERS",
			],
		},
	},

	// ── Each row's share of the total (#426) ──
	{
		id: "epics-exploration-split",
		question: "What share of Epics and Exploration adoptions are Epics?",
		expected: {
			selections: [
				"source=law_events&dim=law&measure=adoptions&of_total=1&f=law:in:LAW_EPICS,LAW_EXPLORATION",
			],
		},
	},
	{
		id: "wins-split-by-nation",
		question: "What share of all wins went to each nation?",
		expected: {
			selections: [
				"source=player_summaries&dim=nation&measure=wins&of_total=1",
				"source=games&dim=winner_nation&measure=matches&of_total=1",
			],
		},
	},
	{
		id: "player-law-preference",
		question: "how often does Nefertari choose exploration over epics",
		expected: {
			selections: [
				`source=law_events&dim=law&measure=adoptions&of_total=1&f=law:in:LAW_EPICS,LAW_EXPLORATION&f=player:in:${NEFERTARI}`,
			],
		},
	},

	// ── Not expressible ──
	{
		id: "religion-founded",
		question: "Which religion gets founded first most often?",
		expected: { unsupported: true, suggests: [] },
	},
	{
		id: "religion-first-each-game",
		question: "Which religion is founded first in each game?",
		expected: { unsupported: true, suggests: [] },
	},
	{
		id: "cities-lost-to-rebels",
		question: "How many cities have players lost to rebels?",
		expected: { unsupported: true, suggests: [] },
	},
	{
		id: "win-streak",
		question: "Which player has the longest win streak?",
		expected: { unsupported: true },
	},
	{
		id: "first-tech",
		question: "What's the most common first tech players research?",
		expected: { unsupported: true },
	},
	{
		// The Simultaneous Turns setting, which is not a turn style.
		id: "simultaneous-opening",
		question: "Does a simultaneous opening reduce the first-move advantage?",
		expected: { unsupported: true },
	},
	{
		id: "characters-killed",
		question: "How many characters die in battle per game on average?",
		expected: { unsupported: true, suggests: [] },
	},
	{
		id: "nation-matchups",
		question: "Which two nations face each other most often in duels?",
		expected: { unsupported: true },
	},
	{
		id: "resources-traded",
		question: "Who has traded the most resources?",
		expected: { unsupported: true, suggests: [] },
	},

	// ── Names the rosters do not hold ──
	{
		id: "unknown-player",
		question: "How many games has Gilgamesh99 played?",
		expected: { refused: true },
	},
];
