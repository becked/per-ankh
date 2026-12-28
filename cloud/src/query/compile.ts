// One compiler: a typed selection in, bound SQL out.
//
// The shape already exists here. `buildAdminGameFilterWhere`
// (cloud/src/games-scope.ts) takes a typed `AdminGameFilter` and returns
// `{ clause, where, binds }` — never a string from its caller. This is that
// generalized: a catalog in place of four hardcoded predicates, and the same
// rule that nothing a caller supplied is ever concatenated into the statement.
// Every literal in the SQL below was written in catalog.ts; every value the
// caller chose is a `?`.
//
// Three bounds compile in here rather than being asked per request:
//
//   * Every selection is an aggregate over a GROUP BY. There is no raw-row
//     projection in the grammar, so no expressible selection returns the whole
//     of `game_player_turn` — the widest thing it can ask for is one row per
//     distinct combination of at most three dimensions. An extremum can also
//     name the one game that holds it (recordGameIdSql).
//   * A row cap, bound rather than interpolated, so the result is bounded even
//     when the grouping isn't. The statement reads one row past the cap, which
//     is how runQuery (handlers.ts) knows that the answer was cut off.
//   * The corpus. `is_public = 1` is a visibility rule rather than a question,
//     so it is not expressible and not overridable: a private game can never
//     reach an answer. Challenge runs are out for the reason
//     buildGlobalSliceWhere gives — one fixed map replayed to a rule set, so
//     their yields and turn counts describe the challenge rather than how the
//     game is played — which makes this corpus the same one the global stats
//     slices cover.

import { noChallengeRunsSql } from "../games-scope";
import {
	DUEL_OPPONENT_JOIN_SQL,
	IDENTITY_JOIN_SQL,
	ONE_UPLOAD_PER_MATCH_SQL,
	SEAT_KEY_SQL,
	SEAT_OWNERS_CTE_SQL,
	TOURNAMENT_GAME_IDS_SQL,
	TOURNAMENT_PHASE_GAME_IDS_SQL,
	compositionGameIdsSql,
	dimensionByKey,
	filterByKey,
	measureByKey,
	type CatalogMeasure,
	type DimensionType,
	type QuerySource,
	type Reach,
	type ValueType,
} from "./catalog";
import type { QueryFilter, QuerySelection } from "./select";

export interface ResultColumn {
	// The catalog key the client reads this column back under.
	key: string;
	label: string;
	// `denominator` is the bottom of a ratio measure, and `total_share` the
	// row's percentage of the rows' total (`of_total`). The measure's own value
	// is the only `measure` column.
	role: "dimension" | "measure" | "key" | "denominator" | "total_share";
	type: DimensionType | "number";
	// The SELECT alias. Positional (`d0`, `d0_k0`, `value`) rather than derived
	// from the key, so no catalog key ever reaches the statement as an
	// identifier.
	alias: string;
}

export interface CompiledQuery {
	sql: string;
	binds: (string | number)[];
	columns: ResultColumn[];
}

// What one counted thing is, as SQL. Every one of these keys on
// `g.xml_game_id` rather than on `g.game_id`, which is the point: both players
// uploading one match makes two rows in `games`, and other surfaces already
// collapse them on the save's own id, such as the rating model in
// ratings/duels.ts. A measure that counts matches has to agree with them.
//
// No count is denominated in uploads. `save` is still a unit — `max_turns`
// carries it, because it reads every upload and the longest game is the longest
// game however many of them record it — but it is an aggregate, so measureSql
// returns before this point. A save-unit count added later is what the refusal
// below is for, in the shape compileFilter uses for a key the catalog did not
// mint: resolved here rather than assumed.
function unitKeySql(measure: CatalogMeasure, source: QuerySource): string {
	switch (measure.unit) {
		case "match":
			return "g.xml_game_id";
		case "seat":
			return SEAT_KEY_SQL;
		case "event":
			return source.eventKeySql;
		case "save":
			throw new Error(`measure ${measure.key} has no count expression`);
	}
}

function countSqlFor(measure: CatalogMeasure, source: QuerySource): string {
	return `COUNT(DISTINCT ${unitKeySql(measure, source)})`;
}

// `conditions` are a share measure's, compiled.
function measureSql(
	measure: CatalogMeasure,
	source: QuerySource,
	conditions: readonly string[],
): string {
	if (measure.share) {
		if (conditions.length === 0) {
			throw new Error(`measure ${measure.key} has no share condition`);
		}
		const top = `COUNT(DISTINCT CASE WHEN ${conditions.join(" AND ")} THEN ${unitKeySql(measure, source)} END)`;
		return `100.0 * ${top} / ${countSqlFor(measure, source)}`;
	}
	if (measure.countSql) return measure.countSql.sql;
	if (measure.agg) return `${measure.agg.fn}(${measure.agg.sql})`;
	return countSqlFor(measure, source);
}

// The bottom of a ratio measure, or null for a measure that is no ratio.
function denominatorSql(
	measure: CatalogMeasure,
	source: QuerySource,
): string | null {
	if (measure.share) return countSqlFor(measure, source);
	return measure.countSql?.ratioBottomSql ?? null;
}

// Every `games.game_id` is a nanoid(21) (games.ts).
const GAME_ID_LENGTH = 21;

/**
 * The game that holds a MIN or MAX, as an aggregate over the same rows.
 *
 * One string per row, compared as text: the value, then the save date, then the
 * game id. The greatest string is the record's game, so a tie goes to the most
 * recent save and then to the highest id. The value is offset to ten digits so
 * that text order is number order, and counted down for a MIN. A null save date
 * is a space, which sorts below any date.
 *
 * An aggregate rather than a bare `g.game_id`: SQLite reads a bare column from
 * the row holding the MIN or MAX, but does not say which row on a tie. It also
 * keeps the id out of the GROUP BY, where it would split the groups.
 */
function recordGameIdSql(agg: { fn: "MIN" | "MAX"; sql: string }): string {
	const rank =
		agg.fn === "MAX" ? `1000000000 + ${agg.sql}` : `1999999999 - ${agg.sql}`;
	return `substr(MAX((${rank}) || COALESCE(g.save_date, ' ') || g.game_id), -${GAME_ID_LENGTH})`;
}

/**
 * Whether this measure's answer moves with how many rows carry the value, so
 * the corpus has to be narrowed to one upload per match before it runs.
 *
 * An average and a sum both do. An average divides by the rows it was handed
 * and a sum adds them up, so both double when a match was uploaded twice: the
 * only visible symptom of a sum that skipped this is that every duel's unit
 * count is twice what it should be, which looks like a plausible number. A
 * count says DISTINCT over the key its unit names, and a MIN or MAX reads the
 * same extremum however many copies of a row are there, so neither needs it —
 * narrowing them would be a second answer to a question already answered. The
 * exception is an extremum whose unit is a match, such as `min_turns`: it
 * compares whole matches, so each one has to come from a single upload.
 *
 * The criterion is read off the aggregate function and the unit rather than
 * declared per entry, so an average or a sum added to the catalog later gets
 * the narrowing without anyone remembering to ask. The switch is exhaustive on
 * purpose: a function added to `agg.fn` (catalog.ts) fails to compile here
 * until it says which side it falls on.
 */
export function needsOneUploadPerMatch(measure: CatalogMeasure): boolean {
	if (!measure.agg) return false;
	switch (measure.agg.fn) {
		case "AVG":
		case "SUM":
			return true;
		case "MIN":
		case "MAX":
			return measure.unit === "match";
	}
}

// A value as it is bound. Numbers and booleans go over as numbers rather than
// as the strings the selection carries them in, so a comparison against an
// INTEGER column doesn't rest on SQLite's affinity rules to mean what it says.
function bindValue(type: ValueType, raw: string): string | number {
	return type === "number" || type === "boolean" ? Number(raw) : raw;
}

function compileFilter(
	source: QuerySource,
	filter: QueryFilter,
	binds: (string | number)[],
): string {
	// Resolved rather than trusted: the parse checked the same thing, and a
	// second caller of this module would not have gone through it.
	const spec = filterByKey(source, filter.key);
	if (!spec) throw new Error(`unknown filter ${filter.key}`);

	if (spec.type === "game_mode") {
		// One subquery per value. The game mode this filter offers is the
		// roster's composition, not the `games.game_mode` column — the catalog
		// entry says why — so each value is read from the one place that
		// defines the three compositions (games-scope.ts), and a duel here is
		// the duel /stats slices by and the rating model rates. Nothing is
		// bound: a value selects which compiled-in fragment to name, and
		// `normalizeValue` refused any value that names none — resolved again
		// here rather than trusted, for the reason the key resolution above
		// gives.
		//
		// `in` joins the arms with OR and `not_in` with AND, which is what the
		// operators mean over a set of subqueries: "a duel or an FFA" against
		// "neither a duel nor an FFA". Neither form has the NULL hole the
		// column comparison below has, because `g.game_id` is never null.
		if (filter.op !== "in" && filter.op !== "not_in") {
			throw new Error(`filter ${filter.key} takes a set operator`);
		}
		const negated = filter.op === "not_in";
		const arms = filter.values.map((v) => {
			const ids = compositionGameIdsSql(v);
			if (!ids) throw new Error(`unknown game mode ${v}`);
			return `g.game_id ${negated ? "NOT IN" : "IN"} (${ids})`;
		});
		if (arms.length === 1) return arms[0];
		return `(${arms.join(negated ? " AND " : " OR ")})`;
	}

	if (spec.type === "tournament" || spec.type === "tournament_phase") {
		// The games attached to completed tournament matches — one
		// tournament's, or every tournament's in one phase — read from the one
		// place that defines them (games-scope.ts). `status='complete'` is part
		// of that definition, so a tournament question here covers the same
		// saves that tournament's own stats bundle does. The id or phase is
		// bound, so a value naming none selects nothing.
		const ids =
			spec.type === "tournament"
				? TOURNAMENT_GAME_IDS_SQL
				: TOURNAMENT_PHASE_GAME_IDS_SQL;
		const arms = filter.values.map((v) => {
			binds.push(v);
			return `g.game_id IN (${ids})`;
		});
		return arms.length === 1 ? arms[0] : `(${arms.join(" OR ")})`;
	}

	if (spec.seatEvents) {
		const { table, column, skipsUnrecorded } = spec.seatEvents;
		const exists = (values: readonly string[]): string => {
			for (const v of values) binds.push(bindValue(spec.type, v));
			return `EXISTS (SELECT 1 FROM ${table} ev
			   WHERE ev.game_id = ps.game_id AND ev.player_index = ps.player_index
			     AND ev.${column} IN (${values.map(() => "?").join(", ")}))`;
		};
		switch (filter.op) {
			case "in":
				return exists(filter.values);
			case "not_in":
				return (
					(skipsUnrecorded
						? `EXISTS (SELECT 1 FROM ${table} ev WHERE ev.game_id = ps.game_id) AND `
						: "") + `NOT ${exists(filter.values)}`
				);
			case "all":
				return filter.values.map((v) => exists([v])).join(" AND ");
			case "gte":
			case "lte":
				throw new Error(`filter ${filter.key} takes a set operator`);
		}
	}

	if (!spec.sql) throw new Error(`filter ${filter.key} has no column`);

	if (spec.jsonArray) {
		if (filter.op !== "in" && filter.op !== "not_in") {
			throw new Error(`filter ${filter.key} takes a set operator`);
		}
		for (const v of filter.values) binds.push(bindValue(spec.type, v));
		const exists = `EXISTS (SELECT 1 FROM json_each(${spec.sql}) je
			   WHERE je.value IN (${filter.values.map(() => "?").join(", ")}))`;
		// A NULL array has no members, so it needs its own test to satisfy
		// neither operator, as a NULL column does below.
		return filter.op === "in"
			? exists
			: `${spec.sql} IS NOT NULL AND NOT ${exists}`;
	}

	// The unary `+` keeps SQLite from choosing the join order by this filter.
	// Without it, the planner can look the opponent up by account before it
	// has the match, which pairs every seat of one player with every seat of
	// the other.
	const column = spec.reach === "opponent" ? `+${spec.sql}` : spec.sql;

	switch (filter.op) {
		case "gte":
		case "lte": {
			binds.push(bindValue(spec.type, filter.values[0]));
			return `${column} ${filter.op === "gte" ? ">=" : "<="} ?`;
		}
		case "in":
		case "not_in": {
			const placeholders = filter.values
				.map((v) => {
					binds.push(bindValue(spec.type, v));
					return "?";
				})
				.join(", ");
			// Plain SQL semantics on the negative form: a row whose value is
			// NULL satisfies neither `IN` nor `NOT IN`, so "nation is not Rome"
			// does not return seats with no recorded nation. Left as SQL reads
			// it rather than widened with an `IS NULL` arm — the alternative is
			// a rule the filter's name doesn't carry — and said plainly in
			// docs/api-reference.md.
			return `${column} ${filter.op === "in" ? "IN" : "NOT IN"} (${placeholders})`;
		}
		case "all":
			throw new Error(`filter ${filter.key} does not take 'all'`);
	}
}

/**
 * Compile a parsed selection into one bound statement, plus the columns the
 * rows come back under.
 *
 * Throws only on a selection that never came through `parseSelection` — every
 * key is resolved against the catalog again here rather than assumed, so a
 * second caller cannot skip the validation by constructing the object itself.
 */
export function compileQuery(
	source: QuerySource,
	selection: QuerySelection,
): CompiledQuery {
	const measure = measureByKey(source, selection.measure);
	if (!measure) throw new Error(`unknown measure ${selection.measure}`);

	const columns: ResultColumn[] = [];
	const selectParts: string[] = [];
	const groupParts: string[] = [];
	// The expressions an identity grouping keys on. Collected in the loop
	// because the WHERE they constrain is built after it.
	const identityGroupings: string[] = [];
	let groupsByGame = false;

	let needsPlayer = measure.reach === "player" || measure.unit === "seat";
	let needsIdentity = false;
	let needsOpponent = false;
	// What an entry's reach brings into scope. The opponent's join compares
	// against the seat's own owner, so it brings the owner's join in too.
	const noteReach = (reach: Reach): void => {
		if (reach === "player" || reach === "identity" || reach === "opponent") {
			needsPlayer = true;
		}
		if (reach === "identity" || reach === "opponent") needsIdentity = true;
		if (reach === "opponent") needsOpponent = true;
	};

	selection.dimensions.forEach((key, i) => {
		const dim = dimensionByKey(source, key);
		if (!dim) throw new Error(`unknown dimension ${key}`);
		noteReach(dim.reach);
		if (dim.type === "identity") identityGroupings.push(dim.sql);
		if (dim.type === "game") groupsByGame = true;

		const alias = `d${i}`;
		selectParts.push(`${dim.labelSql ?? dim.sql} AS ${alias}`);
		groupParts.push(dim.sql);
		columns.push({
			key: dim.key,
			label: dim.label,
			role: "dimension",
			type: dim.type,
			alias,
		});

		(dim.keyColumns ?? []).forEach((k, j) => {
			const keyAlias = `${alias}_k${j}`;
			selectParts.push(`${k.sql} AS ${keyAlias}`);
			groupParts.push(k.sql);
			columns.push({
				key: `${dim.key}_${k.suffix}`,
				label: `${dim.label} ${k.suffix}`,
				role: "key",
				type: k.type ?? "text",
				alias: keyAlias,
			});
		});
	});

	const binds: (string | number)[] = [];
	const whereParts = [`g.is_public = 1`, noChallengeRunsSql("g")];

	// A question grouped by account answers about accounts, so a seat that
	// resolves to none is out of its corpus.
	//
	// Dropped rather than labelled, which is the opposite of what a value
	// dimension's NULL gets, because the row is not an answer. Every
	// unresolved seat shares the one NULL key, so SQL collects all of them, AI
	// seats and human ones together, into a single group. Under the default
	// `value DESC` it leads a player ranking, and it names nobody. It is also
	// the only player-facing surface that would show it — the played-games
	// board joins credited seats to accounts (stats/handlers.ts), so an
	// unresolved seat produces no row there either.
	//
	// What this costs: a Player grouping no longer sums to the seat total, and
	// nothing in the response says how many seats were left out.
	//
	// `duel_opponent` is grouped the same way, for the same reason: every seat
	// outside a duel shares its NULL key, and so does every duel seat whose
	// other seat has no owner.
	//
	// The grouping is what needs the predicate. A `player` filter is IN/NOT IN
	// over user_ids, and NULL satisfies neither.
	//
	// A value dimension keeps its NULL row because there the row is an answer:
	// an unrecorded `difficulty` is one bucket of that column, and leaving it out
	// would overstate the share of every recorded value.
	for (const sql of new Set(identityGroupings)) {
		whereParts.push(`${sql} IS NOT NULL`);
	}

	// The aggregates that have to read each match from a single upload, such as
	// an average or a sum, run over one upload per match. The criterion is
	// needsOneUploadPerMatch above, which is also what the guard tests split
	// on, so neither side is a second spelling of the rule. A grouping by game
	// needs the same whatever the measure, or a match uploaded twice is two rows.
	if (needsOneUploadPerMatch(measure) || groupsByGame)
		whereParts.push(ONE_UPLOAD_PER_MATCH_SQL);

	for (const filter of selection.filters) {
		const spec = filterByKey(source, filter.key);
		if (spec) noteReach(spec.reach);
		whereParts.push(compileFilter(source, filter, binds));
	}

	// The SELECT list comes before the WHERE in the statement, so the values of
	// the conditions are bound before the filters' values.
	const shareBinds: (string | number)[] = [];
	const conditions = selection.share.map((condition) => {
		const spec = filterByKey(source, condition.key);
		if (spec) noteReach(spec.reach);
		return compileFilter(source, condition, shareBinds);
	});
	binds.unshift(...shareBinds);

	const labelOf = (m: CatalogMeasure): string =>
		(groupsByGame ? m.labelPerGame : null) ?? m.label;
	const valueSql = measureSql(measure, source, conditions);
	selectParts.push(`${valueSql} AS value`);
	columns.push({
		key: "value",
		label: labelOf(measure),
		role: "measure",
		type: "number",
		alias: "value",
	});
	if (
		measure.agg &&
		(measure.agg.fn === "MIN" || measure.agg.fn === "MAX") &&
		measure.agg.linksGame
	) {
		selectParts.push(`${recordGameIdSql(measure.agg)} AS value_k0`);
		columns.push({
			key: "value_game_id",
			label: `${measure.label} game_id`,
			role: "key",
			type: "text",
			alias: "value_k0",
		});
	}
	const bottomSql = denominatorSql(measure, source);
	if (bottomSql !== null) {
		// The bottom is a count the catalog also has as a measure, so it takes
		// that measure's label.
		const count = measureByKey(
			source,
			measure.unit === "seat" ? "seats" : "matches",
		);
		if (!count) throw new Error(`no count for the bottom of ${measure.key}`);
		selectParts.push(`${bottomSql} AS value_denominator`);
		columns.push({
			key: "value_denominator",
			label: labelOf(count),
			role: "denominator",
			type: "number",
			alias: "value_denominator",
		});
	}
	if (selection.ofTotal) {
		// The window runs after GROUP BY and before LIMIT, so the total covers
		// the groups that the row cap leaves out.
		selectParts.push(
			`100.0 * ${valueSql} / SUM(${valueSql}) OVER () AS value_total_share`,
		);
		columns.push({
			key: "value_total_share",
			label: "Share of rows' total (%)",
			role: "total_share",
			type: "number",
			alias: "value_total_share",
		});
	}

	// `player_summaries` is its own join when it isn't already the source.
	const joins: string[] = [];
	if (source.key !== "games") {
		joins.push(`JOIN games g ON g.game_id = ${source.alias}.game_id`);
	}
	if (needsPlayer && source.key !== "player_summaries") {
		joins.push(
			`JOIN player_summaries ps ON ps.game_id = ${source.alias}.game_id
			   AND ps.player_index = ${source.alias}.player_index`,
		);
	}
	// Added only when something in the selection asks who a seat belongs to.
	// The seat-owner fragment reads every public seat and the online-id links
	// to resolve one owner per seat, which is not worth paying for on a
	// question that never mentions a player. The opponent's join comes after
	// the owner's, which it compares against.
	if (needsIdentity) joins.push(IDENTITY_JOIN_SQL);
	if (needsOpponent) joins.push(DUEL_OPPONENT_JOIN_SQL);

	const from =
		source.key === "games"
			? "FROM games g"
			: `FROM ${source.table} ${source.alias}`;

	// Deduped: an identity dimension groups on the same expression its first
	// key column selects, and repeating it in the GROUP BY reads as two
	// groupings.
	const groupBy = [...new Set(groupParts)];

	const dimAliases = columns
		.filter((c) => c.role === "dimension")
		.map((c) => c.alias);
	// A tiebreak on the grouping, always: without one, two rows tied on the
	// measure come back in whatever order the scan produced, and the row cap
	// then decides which of them the reader sees.
	//
	// Most rows of a list of games tie, so there the newest save comes first.
	const gameTiebreak = groupsByGame
		? ["g.save_date DESC", "g.game_id ASC"]
		: [];
	const byDimension = dimAliases.map((a) => `${a} ASC`);
	const orderBy =
		selection.sort === "dimension_asc"
			? [...byDimension, ...gameTiebreak]
			: [
					`value ${selection.sort === "measure_asc" ? "ASC" : "DESC"}`,
					...gameTiebreak,
					...byDimension,
				];

	binds.push(selection.limit + 1);

	const sql = [
		needsIdentity ? `WITH ${SEAT_OWNERS_CTE_SQL}` : "",
		`SELECT ${selectParts.join(", ")}`,
		from,
		...joins,
		`WHERE ${whereParts.join(" AND ")}`,
		groupBy.length > 0 ? `GROUP BY ${groupBy.join(", ")}` : "",
		orderBy.length > 0 ? `ORDER BY ${orderBy.join(", ")}` : "",
		"LIMIT ?",
	]
		.filter((part) => part !== "")
		.join("\n");

	return { sql, binds, columns };
}
