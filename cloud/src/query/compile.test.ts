import { describe, expect, it } from "vitest";
import { compileQuery, needsOneUploadPerMatch } from "./compile";
import { SOURCES, type CatalogMeasure } from "./catalog";
import { parseSelection } from "./select";
import type { CompiledQuery } from "./compile";

function compile(qs: string): CompiledQuery {
	const parsed = parseSelection(new URLSearchParams(qs));
	if (!parsed.ok) throw new Error(parsed.message);
	return compileQuery(parsed.source, parsed.selection);
}

// A measure as a selection can name it: a share measure needs a condition.
function selectable(measure: CatalogMeasure): string {
	return measure.share
		? `${measure.key}&share=map_size:in:MAPSIZE_SMALLEST`
		: measure.key;
}

// Collapse the statement's whitespace so an assertion reads as one fragment
// rather than as the formatting it happens to be emitted with.
function flat(sql: string): string {
	return sql.replace(/\s+/g, " ");
}

describe("the corpus every selection runs over", () => {
	it("is public games with challenge runs excluded, always", () => {
		for (const qs of [
			"source=games&measure=matches",
			"source=player_summaries&measure=seats&dim=nation",
			"source=game_player_turn&measure=avg_legitimacy",
		]) {
			const sql = flat(compile(qs).sql);
			expect(sql, qs).toContain("g.is_public = 1");
			expect(sql, qs).toContain("challenge_submissions");
		}
	});

	it("is not expressible, so it cannot be turned off", () => {
		// There is no catalog entry for is_public, which is what makes the
		// predicate a visibility rule rather than a facet.
		expect(() =>
			compile("source=games&measure=matches&f=is_public:in:0"),
		).toThrow();
	});
});

describe("binding", () => {
	it("binds every caller-supplied value", () => {
		const { sql, binds } = compile(
			"source=player_summaries&measure=matches" +
				"&f=nation:in:NATION_ROME,NATION_EGYPT&f=final_points:gte:100&limit=25",
		);
		expect(sql).not.toContain("NATION_ROME");
		expect(sql).not.toContain("100");
		// Values in selection order, then one past the row cap.
		expect(binds).toEqual(["NATION_ROME", "NATION_EGYPT", 100, 26]);
	});

	it("binds a number as a number", () => {
		// Rather than leaning on SQLite's affinity rules to turn '50' into 50
		// at the comparison.
		const { binds } = compile(
			"source=game_player_turn&measure=avg_science&f=turn:gte:50",
		);
		expect(binds[0]).toBe(50);
	});

	it("ends every statement one row past the row cap", () => {
		const { sql, binds } = compile("source=games&measure=matches&limit=7");
		expect(sql.trimEnd().endsWith("LIMIT ?")).toBe(true);
		expect(binds.at(-1)).toBe(8);
	});
});

describe("the game mode filter", () => {
	// Its values are roster compositions rather than the `games.game_mode`
	// column, so it is the one filter whose values name a predicate instead of
	// being compared against a column. What is checked here is that each value
	// compiles to the composition /stats slices by, and that the two set
	// operators mean what they say over a set of subqueries.
	it("compiles a value to the composition predicate it names", () => {
		const { sql, binds } = compile(
			"source=games&measure=matches&f=game_mode:in:duel",
		);
		const flattened = flat(sql);
		expect(flattened).toContain(
			"g.game_id IN (SELECT game_id FROM player_summaries " +
				"GROUP BY game_id HAVING COUNT(*) = 2 AND SUM(is_human) = 2)",
		);
		// Nothing bound but the row cap: the value picked a compiled-in
		// fragment, so there is no literal of the caller's in the statement.
		expect(binds).toEqual([51]);
		expect(flattened).not.toContain("duel");
	});

	it("joins several values with OR, and their negation with AND", () => {
		expect(
			flat(compile("source=games&measure=matches&f=game_mode:in:duel,ffa").sql),
		).toContain("HAVING COUNT(*) = 2 AND SUM(is_human) = 2) OR g.game_id IN (");

		const negated = flat(
			compile("source=games&measure=matches&f=game_mode:not_in:duel,ffa").sql,
		);
		expect(negated).toContain("g.game_id NOT IN (");
		expect(negated).toContain(
			"HAVING COUNT(*) = 2 AND SUM(is_human) = 2) AND g.game_id NOT IN (",
		);
	});

	it("refuses a value that names no composition", () => {
		// Refused at the parse rather than left to select nothing: a value
		// compared against a column can name nothing and return no rows, but a
		// composition value with no fragment has no predicate to compile to.
		// NETWORK is the test case on purpose — it is a value the column this
		// filter replaced did take.
		expect(() =>
			compile("source=games&measure=matches&f=game_mode:in:NETWORK"),
		).toThrow();
	});

	it("is offered at every grain, because it is a property of the game", () => {
		for (const source of SOURCES) {
			expect(
				source.filters.map((f) => f.key),
				source.key,
			).toContain("game_mode");
		}
	});

	it("is a filter and not a grouping", () => {
		// The three compositions do not partition the corpus — a game with two
		// humans and any AI matches none of them — so a grouping on it would
		// carry a NULL row for a bucket with no name. This also pins that the
		// `games.game_mode` dimension it replaced is gone: one key, and it is
		// not groupable.
		for (const source of SOURCES) {
			expect(
				source.dimensions.map((d) => d.key),
				source.key,
			).not.toContain("game_mode");
		}
	});
});

describe("the tournament phase filter", () => {
	it("compiles to the completed matches of the phase, with the phase bound", () => {
		const { sql, binds } = compile(
			"source=games&measure=matches&f=tournament_phase:in:championship",
		);
		const flattened = flat(sql);
		expect(flattened).toContain(
			"g.game_id IN (SELECT DISTINCT m.game_id FROM tournament_matches m",
		);
		expect(flattened).toContain("WHERE r.phase = ?");
		expect(flattened).toContain("m.status = 'complete'");
		expect(binds).toEqual(["championship", 51]);
	});

	it("composes with the tournament filter into one event's phase", () => {
		const { sql, binds } = compile(
			"source=games&measure=matches" +
				"&f=tournament:in:bbbbbbbbbbbbbbbbbbbbb" +
				"&f=tournament_phase:in:championship",
		);
		expect(flat(sql)).toContain("r.tournament_id = ?");
		expect(flat(sql)).toContain("r.phase = ?");
		expect(binds).toEqual(["bbbbbbbbbbbbbbbbbbbbb", "championship", 51]);
	});
});

describe("the filters on what a player did in the match", () => {
	const EV = (column: string, table: string, marks: string): string =>
		`EXISTS (SELECT 1 FROM ${table} ev WHERE ev.game_id = ps.game_id AND ev.player_index = ps.player_index AND ev.${column} IN (${marks}))`;

	it("requires every value under all, one subquery each", () => {
		const { sql, binds } = compile(
			"source=player_summaries&measure=win_rate" +
				"&f=adopted_law:all:LAW_AUTARKY,LAW_COIN_DEBASEMENT",
		);
		const one = EV("law", "law_events", "?");
		expect(flat(sql)).toContain(`${one} AND ${one}`);
		expect(binds.slice(0, 2)).toEqual(["LAW_AUTARKY", "LAW_COIN_DEBASEMENT"]);
	});

	it("takes any value under in, and none under not_in", () => {
		const any = flat(
			compile(
				"source=player_summaries&measure=wins&f=researched_tech:in:TECH_STEEL,TECH_COINAGE",
			).sql,
		);
		expect(any).toContain(` AND ${EV("tech", "tech_events", "?, ?")}`);
		const none = flat(
			compile(
				"source=player_summaries&measure=wins&f=built_wonder:not_in:IMPROVEMENT_PYRAMIDS",
			).sql,
		);
		expect(none).toContain(` AND NOT ${EV("wonder", "wonder_events", "?")}`);
	});

	it("leaves out an upload with no recorded laws under not_in, for laws only", () => {
		const none = (filter: string) =>
			flat(compile(`source=player_summaries&measure=wins&f=${filter}`).sql);
		const recorded = (table: string) =>
			`EXISTS (SELECT 1 FROM ${table} ev WHERE ev.game_id = ps.game_id) AND NOT`;
		expect(none("adopted_law:not_in:LAW_SLAVERY")).toContain(
			`${recorded("law_events")} ${EV("law", "law_events", "?")}`,
		);
		expect(none("researched_tech:not_in:TECH_STEEL")).not.toContain(
			recorded("tech_events"),
		);
	});

	it("joins the seat on a source that is not the seat table", () => {
		expect(
			flat(
				compile(
					"source=tech_events&measure=techs_researched&f=adopted_law:in:LAW_AUTARKY",
				).sql,
			),
		).toContain("JOIN player_summaries ps");
	});

	it("is offered exactly where a seat can be named, and nothing else takes all", () => {
		const keys = ["adopted_law", "researched_tech", "built_wonder"];
		for (const source of SOURCES) {
			expect(
				source.filters.filter((f) => f.ops.includes("all")).map((f) => f.key),
				source.key,
			).toEqual(source.joinsPlayer ? keys : []);
		}
	});
});

describe("the turn-order columns", () => {
	it("groups a seat by the stats tab's three positions", () => {
		const sql = flat(
			compile("source=player_summaries&dim=turn_order&measure=wins").sql,
		);
		expect(sql).toContain(
			"CASE WHEN ps.turn_position IS NULL THEN NULL WHEN ps.turn_position = 1 THEN 'first'",
		);
	});

	it("offers turn style at every grain", () => {
		for (const source of SOURCES) {
			const keys = source.dimensions.map((d) => d.key);
			expect(keys, source.key).toContain("turn_style");
		}
	});

	it("offers turn order only where a seat can be named", () => {
		for (const source of SOURCES) {
			expect(
				source.dimensions.some((d) => d.key === "turn_order"),
				source.key,
			).toBe(source.joinsPlayer);
		}
	});
});

describe("measure units", () => {
	it("dedupes a match both players uploaded", () => {
		expect(flat(compile("source=games&measure=matches").sql)).toContain(
			"COUNT(DISTINCT g.xml_game_id)",
		);
	});

	it("keys a seat on the match, not on the save", () => {
		const sql = flat(compile("source=player_summaries&measure=seats").sql);
		expect(sql).toContain(
			"COUNT(DISTINCT g.xml_game_id || ':' || ps.player_index)",
		);
	});

	it("counts a win once however many uploads the match has", () => {
		// SUM(ps.is_winner) is the obvious spelling and counts it twice.
		const sql = flat(compile("source=player_summaries&measure=wins").sql);
		expect(sql).toContain("COUNT(DISTINCT CASE WHEN ps.is_winner = 1");
		expect(sql).not.toContain("SUM(ps.is_winner)");
	});

	it("divides the wins count by the seats count for a win rate", () => {
		const sql = flat(compile("source=player_summaries&measure=win_rate").sql);
		expect(sql).toContain(
			"100.0 * COUNT(DISTINCT CASE WHEN ps.is_winner = 1 THEN g.xml_game_id || ':' || ps.player_index END)" +
				" / COUNT(DISTINCT g.xml_game_id || ':' || ps.player_index)",
		);
	});

	it("keys an event on the source's own grain", () => {
		expect(
			flat(compile("source=wonder_events&measure=wonders_built").sql),
		).toContain("COUNT(DISTINCT g.xml_game_id || ':' || we.wonder)");
	});

	it("narrows the aggregates that need it to one upload per match, on every source", () => {
		// Split on needsOneUploadPerMatch rather than on the string "AVG":
		// the defect this guards against is an aggregate added later that
		// nobody remembers to dedupe, and a sum is one — it adds up however
		// many rows it was handed, so a match uploaded twice doubles it. Under
		// the old split a sum fell into the other bucket, so the suite passed
		// on a sum that double-counted and failed on one that did not.
		//
		// Enumerated from the catalog rather than from a list written here,
		// for the same reason: a hand-written list is the thing that goes
		// stale.
		for (const source of SOURCES) {
			for (const measure of source.measures) {
				if (!needsOneUploadPerMatch(measure)) continue;
				const sql = flat(
					compile(`source=${source.key}&measure=${measure.key}`).sql,
				);
				expect(sql, `${source.key}.${measure.key}`).toContain(
					"ROW_NUMBER() OVER (PARTITION BY xml_game_id",
				);
			}
		}
	});

	it("leaves a count and an extremum below the match reading every upload", () => {
		// They are already invariant: a count says DISTINCT over the key its
		// unit names, and the same extremum comes back however many copies of
		// a row there are. Narrowing them too would be a second answer to a
		// question that is already answered.
		for (const source of SOURCES) {
			for (const measure of source.measures) {
				if (needsOneUploadPerMatch(measure)) continue;
				const sql = flat(
					compile(`source=${source.key}&measure=${selectable(measure)}`).sql,
				);
				expect(sql, `${source.key}.${measure.key}`).not.toContain(
					"ROW_NUMBER()",
				);
			}
		}
	});

	it("narrows a sum, named rather than derived", () => {
		// The one assertion here that does not read needsOneUploadPerMatch, so
		// the rule is pinned against the SQL and not only against its own
		// predicate. A sum over two uploads of one match is double the units
		// that match's seats trained.
		const sql = flat(
			compile("source=player_units_produced&measure=units_produced").sql,
		);
		expect(sql).toContain("SUM(pup.count)");
		expect(sql).toContain("ROW_NUMBER() OVER (PARTITION BY xml_game_id");
	});

	it("reads the shortest game from one upload per match", () => {
		// Two uploads of one match can record different lengths, and the match
		// is as long as the longer one. The longest game needs no narrowing.
		const shortest = flat(compile("source=games&measure=min_turns").sql);
		expect(shortest).toContain("MIN(g.total_turns)");
		expect(shortest).toContain("ROW_NUMBER() OVER (PARTITION BY xml_game_id");
		expect(flat(compile("source=games&measure=max_turns").sql)).not.toContain(
			"ROW_NUMBER()",
		);
	});

	it("names the game that holds the shortest or longest game", () => {
		for (const source of SOURCES) {
			for (const measure of ["min_turns", "max_turns"]) {
				const { sql, columns } = compile(
					`source=${source.key}&measure=${measure}&dim=map_size`,
				);
				const label = `${source.key}.${measure}`;
				expect(columns.at(-1), label).toMatchObject({
					key: "value_game_id",
					role: "key",
					alias: "value_k0",
				});
				// An aggregate, so the id is not a grouping.
				expect(flat(sql), label).toContain("|| g.game_id), -21) AS value_k0");
				expect(flat(sql), label).toContain("GROUP BY g.map_size ORDER BY");
			}
		}
	});

	it("names no game on any other measure", () => {
		for (const source of SOURCES) {
			for (const measure of source.measures) {
				const { key } = measure;
				if (key === "min_turns" || key === "max_turns") continue;
				expect(
					compile(
						`source=${source.key}&measure=${selectable(measure)}`,
					).columns.map((c) => c.key),
					`${source.key}.${key}`,
				).not.toContain("value_game_id");
			}
		}
	});

	it("picks the surviving upload by a property of the corpus", () => {
		// Without the ORDER BY the pick would be D1's scan order, and the same
		// question would answer differently between two runs.
		const sql = flat(compile("source=player_summaries&measure=avg_techs").sql);
		expect(sql).toContain("ORDER BY total_turns DESC, game_id ASC");
	});

	it("picks only from the corpus the question runs over", () => {
		// A private upload that won the pick would then be filtered out by the
		// outer WHERE, and the match would leave the answer entirely.
		const sql = flat(compile("source=games&measure=avg_turns").sql);
		expect(sql).toContain("FROM games WHERE is_public = 1 AND game_id NOT IN");
	});

	it("reads total science off the cumulative column, not the rate", () => {
		// The two science measures answer different questions and must not
		// compile to the same column: `avg_science` is the per-turn rate,
		// `max_science` the running total it accumulates into.
		expect(
			flat(compile("source=game_player_turn&measure=max_science").sql),
		).toContain("MAX(gpt.science_cumulative)");
		expect(
			flat(compile("source=game_player_turn&measure=avg_science").sql),
		).toContain("AVG(gpt.science_per_turn)");
	});
});

describe("joins", () => {
	it("joins games from every other source", () => {
		expect(flat(compile("source=wonder_events&measure=matches").sql)).toContain(
			"JOIN games g ON g.game_id = we.game_id",
		);
	});

	it("leaves the seat join out of a question that never mentions one", () => {
		const sql = flat(compile("source=wonder_events&measure=matches").sql);
		expect(sql).not.toContain("JOIN player_summaries");
	});

	it("adds the identity joins only when a question asks who", () => {
		const without = flat(
			compile("source=wonder_events&measure=matches&dim=wonder").sql,
		);
		expect(without).not.toContain("user_online_ids");

		const with_ = flat(
			compile("source=wonder_events&measure=matches&dim=player").sql,
		);
		expect(with_).toContain("user_online_ids");
		expect(with_).toContain("LEFT JOIN users ud");
	});

	it("does not re-join a source that is already the seat table", () => {
		const sql = flat(compile("source=player_summaries&measure=seats").sql);
		expect(sql).toContain("FROM player_summaries ps");
		expect(sql.match(/JOIN player_summaries/g)).toBeNull();
	});
});

describe("identity", () => {
	it("groups on the account and displays the name", () => {
		const { sql, columns } = compile(
			"source=player_summaries&measure=matches&dim=player",
		);
		// Grouping on the display name instead would merge two accounts that
		// happen to share one.
		expect(flat(sql)).toContain("GROUP BY own.user_id");
		expect(columns.map((c) => c.key)).toEqual([
			"player",
			"player_id",
			"player_slug",
			"value",
		]);
	});

	it("resolves an id only while it names exactly one account", () => {
		// The rule lives in UNAMBIGUOUS_ONLINE_ID_OWNERS_SQL and is read, not
		// restated — an id two accounts claim credits nobody.
		expect(
			flat(compile("source=player_summaries&measure=matches&dim=player").sql),
		).toContain("WHERE NOT EXISTS");
	});

	it("reads one owner per seat of the match, not per upload", () => {
		// SEAT_OWNERS_SQL resolves a seat across every upload of its match, so
		// the join keys on the save's own id and the seat rather than on the
		// upload. Keyed on game_id, the second upload of a match would read no
		// owner for a seat only the first upload's claim reaches.
		expect(
			flat(compile("source=player_summaries&measure=matches&dim=player").sql),
		).toContain(
			"own ON own.xml_game_id = g.xml_game_id AND own.player_index = +ps.player_index",
		);
	});

	it("drops the seats that resolve to no account", () => {
		// All of them share the one NULL key, so they group into a single row
		// that names nobody and leads the default sort.
		expect(
			flat(compile("source=player_summaries&measure=seats&dim=player").sql),
		).toContain("own.user_id IS NOT NULL");
	});

	it("drops them for the grouping only, not for a filter on the same column", () => {
		// A filter is IN/NOT IN over user_ids and NULL satisfies neither, so
		// the predicate would be a second spelling of a rule SQL already has.
		expect(
			flat(
				compile(
					"source=player_summaries&measure=seats&dim=nation" +
						"&f=player:in:O-1ONgvfrVql0yVJiATyh",
				).sql,
			),
		).not.toContain("own.user_id IS NOT NULL");
	});

	it("leaves a value dimension's unrecorded rows in", () => {
		// The opposite call for the opposite reason: `difficulty` is
		// unrecorded for 429 matches against 475 on DIFFICULTY_MAGNIFICENT in
		// that snapshot, and dropping the row would read as 475 of 510.
		expect(
			flat(compile("source=games&measure=matches&dim=difficulty").sql),
		).not.toContain("IS NOT NULL");
	});

	it("narrows to one account by the same expression it groups on", () => {
		// A filter that resolved a seat's owner differently from the grouping
		// would answer "Siontific's games" over a different set of seats than
		// the row labelled Siontific holds.
		const { sql, binds } = compile(
			"source=player_summaries&measure=matches" +
				"&f=player:in:O-1ONgvfrVql0yVJiATyh",
		);
		expect(flat(sql)).toContain("own.user_id IN (?)");
		expect(binds).toContain("O-1ONgvfrVql0yVJiATyh");
	});

	it("brings the identity joins in for a filter, not only a grouping", () => {
		// `reach` carries from the dimension to the filter derived from it, so
		// a question that only narrows by player still gets `own` and `ud` in
		// scope. Without them the WHERE names an alias that is not there.
		const sql = flat(
			compile(
				"source=wonder_events&measure=matches&dim=wonder" +
					"&f=player:in:O-1ONgvfrVql0yVJiATyh",
			).sql,
		);
		expect(sql).toContain("user_online_ids");
		expect(sql).toContain("LEFT JOIN users ud");
		expect(sql).toContain("JOIN player_summaries ps");
	});
});

describe("duel opponent", () => {
	const ID = "O-1ONgvfrVql0yVJiATyh";

	it("joins the opponent only when a selection names it", () => {
		const player = flat(
			compile("source=player_summaries&measure=matches&dim=player").sql,
		);
		expect(player).not.toContain("seat_owners opp");

		const opponent = flat(
			compile("source=player_summaries&measure=matches&dim=duel_opponent").sql,
		);
		expect(opponent).toContain("LEFT JOIN seat_owners own");
		expect(opponent).toContain("LEFT JOIN seat_owners opp");
		expect(opponent).toContain("LEFT JOIN users od");
	});

	it("brings both joins in for a filter, not only a grouping", () => {
		const sql = flat(
			compile(
				`source=wonder_events&measure=matches&dim=wonder&f=duel_opponent:in:${ID}`,
			).sql,
		);
		expect(sql).toContain("JOIN player_summaries ps");
		expect(sql).toContain("LEFT JOIN seat_owners own");
		expect(sql).toContain("LEFT JOIN seat_owners opp");
		expect(sql).toContain("opp.user_id IN (?)");
	});

	it("reads the seat-owner fragment once, however many joins read it", () => {
		// A WITH clause rather than a derived table per join: two derived
		// tables are two materializations (SEAT_OWNERS_CTE_SQL, catalog.ts).
		const sql = flat(
			compile(
				"source=player_summaries&measure=matches&dim=player,duel_opponent",
			).sql,
		);
		expect(sql.startsWith("WITH seat_owners AS (")).toBe(true);
		expect(sql.match(/MIN\(source_rank\) OVER/g)).toHaveLength(1);
	});

	it("takes the other seat of a two-human match played apart", () => {
		const sql = flat(
			compile("source=player_summaries&measure=seats&dim=duel_opponent").sql,
		);
		expect(sql).toContain("opp.player_index <> ps.player_index");
		expect(sql).toContain("HAVING COUNT(*) = 2 AND SUM(is_human) = 2");
		expect(sql).toContain("game_mode IN ('NETWORK', 'PLAY_BY_CLOUD')");
	});

	it("never pairs a seat's owner with themselves", () => {
		// `IS NOT` rather than `<>`, so a seat with no owner of its own keeps
		// its opponent: `<>` against NULL is NULL, which would drop it.
		expect(
			flat(
				compile("source=player_summaries&measure=seats&dim=duel_opponent").sql,
			),
		).toContain("opp.user_id IS NOT own.user_id");
	});

	it("drops the seats with no opponent from a grouping on one", () => {
		expect(
			flat(
				compile("source=player_summaries&measure=seats&dim=duel_opponent").sql,
			),
		).toContain("opp.user_id IS NOT NULL");
	});

	it("excludes the listed opponents by plain NOT IN", () => {
		const { sql, binds } = compile(
			`source=player_summaries&measure=seats&f=duel_opponent:not_in:${ID}`,
		);
		expect(flat(sql)).toContain("opp.user_id NOT IN (?)");
		expect(flat(sql)).not.toContain("opp.user_id IS NOT NULL");
		expect(binds).toEqual([ID, 51]);
	});

	it("keeps the opponent filter out of the join order", () => {
		for (const op of ["in", "not_in"]) {
			const { sql } = compile(
				`source=player_summaries&measure=win_rate&f=player:in:${ID}&f=duel_opponent:${op}:${ID}`,
			);
			expect(flat(sql)).toMatch(/AND \+opp\.user_id (NOT )?IN \(\?\)/);
			// The player filter stays usable as the way into the join.
			expect(flat(sql)).toContain("AND own.user_id IN (?)");
		}
	});

	it("keeps the seat number out of the join order", () => {
		for (const selection of [
			`f=player:in:${ID}&f=duel_opponent:in:${ID}`,
			`dim=duel_opponent&f=player:in:${ID}`,
		]) {
			const { sql } = compile(
				`source=game_player_turn&measure=turn_rows&${selection}`,
			);
			expect(flat(sql)).toContain("own.player_index = +ps.player_index");
		}
	});

	it("groups on the account and displays the name", () => {
		const { columns } = compile(
			"source=player_summaries&measure=wins&dim=duel_opponent",
		);
		expect(columns.map((c) => c.key)).toEqual([
			"duel_opponent",
			"duel_opponent_id",
			"duel_opponent_slug",
			"value",
		]);
	});
});

describe("grouping and ordering", () => {
	it("always groups, so no selection returns raw rows", () => {
		const sql = flat(
			compile("source=game_player_turn&measure=turn_rows&dim=turn").sql,
		);
		expect(sql).toContain("GROUP BY gpt.turn");
	});

	it("is one row when nothing is grouped", () => {
		// A grand total is still an aggregate — there is no raw-row projection
		// in the grammar at all.
		const sql = flat(compile("source=game_player_turn&measure=turn_rows").sql);
		expect(sql).not.toContain("GROUP BY");
		expect(sql).toContain("COUNT(DISTINCT");
	});

	it("breaks a tie on the grouping rather than on scan order", () => {
		const sql = flat(
			compile("source=player_summaries&measure=matches&dim=nation").sql,
		);
		expect(sql).toContain("ORDER BY value DESC, d0 ASC");
	});

	it("orders a list of games by save date, then by id", () => {
		const order = (qs: string) =>
			flat(compile(qs).sql).split("ORDER BY ").at(-1);
		expect(order("source=games&dim=winner_nation,game&measure=matches")).toBe(
			"value DESC, g.save_date DESC, g.game_id ASC, d0 ASC, d1 ASC LIMIT ?",
		);
		expect(
			order("source=games&dim=game&measure=matches&sort=dimension_asc"),
		).toBe("d0 ASC, g.save_date DESC, g.game_id ASC LIMIT ?");
	});

	it("calls the seat counts Players and Winners when a row is one game", () => {
		const label = (qs: string) =>
			compile(`source=player_summaries&${qs}`).columns.find(
				(c) => c.role === "measure",
			)?.label;
		expect(label("measure=seats&dim=game")).toBe("Players");
		expect(label("measure=seats&dim=nation")).toBe("Matches played");
		expect(label("measure=wins&dim=game")).toBe("Winners");
		expect(label("measure=wins&dim=nation")).toBe("Matches won");
	});

	it("narrows a grouping by game to one upload per match, once", () => {
		for (const measure of ["matches", "avg_turns"]) {
			const sql = flat(compile(`source=games&dim=game&measure=${measure}`).sql);
			expect(sql.split("ROW_NUMBER()"), measure).toHaveLength(2);
		}
	});

	it("orders by the grouping when asked to", () => {
		const sql = flat(
			compile(
				"source=player_summaries&measure=matches&dim=nation&sort=dimension_asc",
			).sql,
		);
		expect(sql).toContain("ORDER BY d0 ASC");
	});
});

describe("the mercenary events source", () => {
	it("compiles each of its measures", () => {
		const source = SOURCES.find((s) => s.key === "mercenary_events");
		expect(source).toBeDefined();
		const expected: Record<string, string> = {
			mercenary_offers:
				"COUNT(DISTINCT g.xml_game_id || ':' || me.player_index || ':' || me.event)",
			mercenary_units_taken: "SUM(me.units)",
			avg_mercenary_turn: "AVG(CASE WHEN me.slot = 0 THEN me.turn END)",
		};
		for (const measure of source!.measures.filter((m) => m.key in expected)) {
			const sql = flat(
				compile(
					`source=mercenary_events&dim=mercenary_event&measure=${measure.key}`,
				).sql,
			);
			expect(sql, measure.key).toContain("FROM mercenary_events me");
			expect(sql, measure.key).toContain(expected[measure.key]);
		}
		expect(
			source!.measures.filter((m) => m.key in expected).map((m) => m.key),
		).toEqual(Object.keys(expected));
	});

	it("filters on taken and on the turn", () => {
		const { sql, binds } = compile(
			"source=mercenary_events&dim=mercenary_unit&measure=mercenary_offers" +
				"&f=mercenary_taken:in:1&f=mercenary_turn:lte:40",
		);
		const flattened = flat(sql);
		expect(flattened).toContain("me.taken IN (?)");
		expect(flattened).toContain("me.turn <= ?");
		expect(binds).toEqual([1, 40, 51]);
	});
});

// These are the three questions issue #272 sets as the acceptance test.
// Migration 0057 added `player_units_produced` for Q3.
describe("the issue's acceptance questions", () => {
	it("Q1 — which players in tournament X built the Pyramids", () => {
		const { sql, binds } = compile(
			"source=wonder_events&dim=player&measure=matches" +
				"&f=wonder:in:IMPROVEMENT_PYRAMIDS" +
				"&f=tournament:in:bbbbbbbbbbbbbbbbbbbbb",
		);
		const flattened = flat(sql);
		expect(flattened).toContain("FROM wonder_events we");
		expect(flattened).toContain("we.wonder IN (?)");
		expect(flattened).toContain("g.game_id IN (SELECT DISTINCT m.game_id");
		expect(flattened).toContain("COUNT(DISTINCT g.xml_game_id)");
		expect(binds).toEqual([
			"IMPROVEMENT_PYRAMIDS",
			"bbbbbbbbbbbbbbbbbbbbb",
			51,
		]);
	});

	it("Q2 — how often a player played Carthage with a Schemer ruler", () => {
		const { sql, binds } = compile(
			"source=player_summaries&dim=player&measure=matches" +
				"&f=nation:in:NATION_CARTHAGE" +
				"&f=starting_archetype:in:TRAIT_SCHEMER_ARCHETYPE",
		);
		const flattened = flat(sql);
		expect(flattened).toContain("ps.nation IN (?)");
		expect(flattened).toContain("ps.starting_ruler_archetype IN (?)");
		// The count the issue names as inflated by the double upload. Deduped
		// here because the measure's unit is a match.
		expect(flattened).toContain("COUNT(DISTINCT g.xml_game_id)");
		expect(binds).toEqual(["NATION_CARTHAGE", "TRAIT_SCHEMER_ARCHETYPE", 51]);
	});

	it("Q3 — who built the most ballistae in the tournament", () => {
		const { sql, binds } = compile(
			"source=player_units_produced&dim=player&measure=units_produced" +
				"&f=unit:in:UNIT_BALLISTA" +
				"&f=tournament:in:bbbbbbbbbbbbbbbbbbbbb",
		);
		const flattened = flat(sql);
		expect(flattened).toContain("FROM player_units_produced pup");
		expect(flattened).toContain("pup.unit_type IN (?)");
		expect(flattened).toContain("g.game_id IN (SELECT DISTINCT m.game_id");
		// The seat join is what carries the account the question groups on:
		// the table holds a player_index and nothing else about the seat.
		expect(flattened).toContain("JOIN player_summaries ps");
		// Summed over one upload per match, or a duel both players uploaded
		// reports twice the ballistae either of them built.
		expect(flattened).toContain("SUM(pup.count)");
		expect(flattened).toContain("ROW_NUMBER() OVER (PARTITION BY xml_game_id");
		expect(binds).toEqual(["UNIT_BALLISTA", "bbbbbbbbbbbbbbbbbbbbb", 51]);
	});
});

describe("a share measure", () => {
	const SEAT = "g.xml_game_id || ':' || ps.player_index";

	it("puts the condition in the top only", () => {
		const { sql, columns } = compile(
			"source=player_summaries&measure=seat_share&share=is_winner:in:1&share=nation:in:NATION_ROME",
		);
		const [select, where] = flat(sql).split(" WHERE g.is_public");
		expect(select).toContain(
			`100.0 * COUNT(DISTINCT CASE WHEN ps.is_winner IN (?) AND ps.nation IN (?) THEN ${SEAT} END) / COUNT(DISTINCT ${SEAT}) AS value`,
		);
		expect(where).not.toContain("ps.nation");
		expect(columns.map((c) => [c.role, c.label])).toEqual([
			["measure", "Share of matches played (%)"],
			["denominator", "Matches played"],
		]);
	});

	it("binds the condition's values before the filters'", () => {
		const TOURNAMENT = "bbbbbbbbbbbbbbbbbbbbb";
		const PLAYER = "ppppppppppppppppppppp";
		const { sql, binds } = compile(
			`source=player_summaries&measure=match_share&f=player:in:${PLAYER}&share=tournament:in:${TOURNAMENT}`,
		);
		expect(binds).toEqual([TOURNAMENT, PLAYER, 51]);
		const flattened = flat(sql);
		expect(flattened.indexOf("r.tournament_id = ?")).toBeLessThan(
			flattened.indexOf("own.user_id IN (?)"),
		);
	});

	it("joins the seat and its owner for a condition that needs them", () => {
		const { sql } = compile(
			"source=wonder_events&measure=match_share&share=player:in:x",
		);
		expect(sql).toContain("WITH seat_owners");
		expect(flat(sql)).toContain("JOIN player_summaries ps");
	});

	it("reads every upload, as win_rate does", () => {
		for (const measure of [
			"seat_share&share=is_winner:in:1",
			"match_share&share=is_winner:in:1",
			"win_rate",
		]) {
			const { sql } = compile(`source=player_summaries&measure=${measure}`);
			expect(sql, measure).not.toContain("ROW_NUMBER()");
		}
	});

	it("is offered wherever its sibling count is", () => {
		for (const source of SOURCES) {
			const keys = source.measures.map((m) => m.key);
			expect(keys, source.key).toContain("match_share");
			expect(keys.includes("seat_share"), source.key).toBe(source.joinsPlayer);
		}
	});

	it("gives win_rate the same denominator column", () => {
		const { sql, columns } = compile(
			"source=player_summaries&measure=win_rate",
		);
		expect(flat(sql)).toContain(
			`/ COUNT(DISTINCT ${SEAT}) AS value, COUNT(DISTINCT ${SEAT}) AS value_denominator`,
		);
		expect(columns.at(-1)).toMatchObject({
			role: "denominator",
			label: "Matches played",
		});
	});
});

describe("the share of the rows' total", () => {
	it("is a second column, over every group", () => {
		const { sql, columns } = compile(
			"source=law_events&dim=law&measure=adoptions&of_total=1",
		);
		const count = "COUNT(DISTINCT g.xml_game_id || ':' ||";
		expect(flat(sql)).toContain(`AS value, 100.0 * ${count}`);
		expect(flat(sql)).toContain(`/ SUM(${count}`);
		expect(flat(sql)).toContain("OVER () AS value_total_share");
		expect(columns.map((c) => c.role)).toEqual([
			"dimension",
			"measure",
			"total_share",
		]);
	});
});

describe("the families filter", () => {
	const members = (marks: string) =>
		`EXISTS (SELECT 1 FROM json_each(ps.family_classes) je WHERE je.value IN (${marks}))`;

	it("tests the members of the array", () => {
		const { sql, binds } = compile(
			"source=player_summaries&measure=seats&f=families:in:A,B",
		);
		expect(flat(sql)).toContain(` AND ${members("?, ?")}`);
		expect(binds).toEqual(["A", "B", 51]);
	});

	it("leaves out a seat with no recorded families under not_in", () => {
		const { sql } = compile(
			"source=player_summaries&measure=seats&f=families:not_in:A",
		);
		expect(flat(sql)).toContain(
			`ps.family_classes IS NOT NULL AND NOT ${members("?")}`,
		);
	});
});
