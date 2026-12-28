// The words an Explore answer is shown in: the name of a column's value and
// the format of a measure.
//
// One definition for every surface that prints an answer, on the site and in
// the Worker. $lib/query/vocabularies adds the icons, which only the site
// draws.
//
// Relative imports only, for the reason vocabulary-rosters.ts gives: the
// Worker imports this module across the package boundary.

import {
	formatDate,
	formatEnum,
	formatStoredGameTitle,
} from "../utils/formatting";
import {
	VOCABULARY_ROSTERS,
	type VocabularyRoster,
} from "./vocabulary-rosters";
import type {
	CatalogRosterOption,
	ResultColumn,
	ResultRow,
	ValueType,
} from "./types";

/** The rosters the Worker served with the catalog, as `QueryCatalog.rosters`. */
export type ServedRosters = Readonly<
	Record<string, readonly CatalogRosterOption[]>
>;

/**
 * The roster a column's vocabulary names, from whichever side holds its
 * values: the options and the name each one reads under.
 *
 * The baked table wins where there is one, so a `vocabulary` the Worker starts
 * serving a roster for does not silently change which labels a zType column
 * reads under. `served` is only consulted for a name no baked table has.
 */
export function rosterFor(
	name: string | undefined,
	served: ServedRosters = {},
): VocabularyRoster | null {
	if (name === undefined) return null;
	if (Object.hasOwn(VOCABULARY_ROSTERS, name)) return VOCABULARY_ROSTERS[name];
	const roster = served[name];
	// An empty roster is a failed read on the Worker's side — handleQueryCatalog
	// serves the columns with one rather than a 500 — so it resolves to no
	// vocabulary and that filter falls back to the typed token, which is what
	// every one of them took before it had a roster at all.
	if (!roster || roster.length === 0) return null;
	// Order is the Worker's — TOURNAMENT_ROSTER_SQL hands them over newest
	// first, which is the order a tournament picker is read in.
	const labels = new Map(roster.map((o) => [o.value, o.label]));
	return {
		options: roster.map((o) => o.value),
		// A value the roster no longer carries is still the value a shared link
		// asked about, so it labels itself rather than disappearing from the
		// chip that holds it.
		label: (value) => labels.get(value) ?? value,
	};
}

/**
 * The label for one value of a column — the game's own name where the column
 * has a vocabulary, the zType formatted where it is a zType without one, and
 * the value itself where the column is free text.
 *
 * A null is the row a question could not name: a leader whose archetype the
 * save doesn't record, a game with no recorded mode. Those rows are kept
 * rather than dropped, so they need a label that says what they are. A
 * vocabulary's own `nullLabel` wins over the caller's, for a column whose NULL
 * row is not only a gap in the record.
 *
 * An identity dimension has no such row — the Worker drops the seats that
 * resolve to no account (compileQuery, cloud/src/query/compile.ts) — so
 * `nullLabel` is only ever reached for a value column.
 *
 * Takes the roster already resolved rather than the name of one, because
 * resolving a served roster builds a Map over the whole roster and the answer
 * is the same for every row of a column. The caller resolves one per column.
 */
export function valueLabel(
	value: string | number | null,
	type: ValueType | "number",
	vocab: VocabularyRoster | null,
	nullLabel: string,
): string {
	if (value === null) return vocab?.nullLabel ?? nullLabel;
	if (type === "boolean") return value === 1 || value === "1" ? "Yes" : "No";
	if (typeof value === "number") return String(value);
	// `text` and `identity` are the columns whose value is somebody's words —
	// a seat's in-save name, an account's display name. Formatting those would
	// cut a name containing an underscore in half.
	if (type !== "enum") return value;
	if (vocab) return vocab.label(value);
	// A zType with no roster: its prefix is its own first token
	// (OCCURRENCELEVEL_, …), so strip up to the first underscore rather than
	// keeping a list of prefixes in step with the catalog. Every column this
	// still reaches spells its prefix that way; a column whose values did not —
	// the bare NETWORK and two-word SINGLE_PLAYER the old `games.game_mode`
	// filter offered — is one to give a vocabulary above rather than a case
	// here. It also still catches a value a roster is missing, which is why it
	// is not an exhaustiveness check.
	const underscore = value.indexOf("_");
	return underscore === -1
		? value
		: formatEnum(value, value.slice(0, underscore + 1));
}

/**
 * The title of the game a row stands for, from the key columns a `game`
 * grouping carries.
 */
function gameLabel(row: ResultRow, key: string): string {
	const text = (suffix: string): string | null => {
		const value = row[`${key}_${suffix}`];
		return value == null ? null : String(value);
	};
	const turns = text("total_turns");
	return formatStoredGameTitle({
		display_name: text("display_name"),
		game_name: text("name"),
		user_nation: text("user_nation"),
		total_turns: turns === null ? null : Number(turns),
	});
}

/** The save date of the game a row stands for, shown beside its title. */
export function gameDate(
	row: ResultRow,
	column: Pick<ResultColumn, "key" | "type">,
): string | null {
	const date = column.type === "game" ? row[`${column.key}_save_date`] : null;
	return date == null ? null : formatDate(String(date));
}

/** What a dimension column's cell says in one row of an answer. */
export function cellLabel(
	row: ResultRow,
	column: Pick<ResultColumn, "key" | "type">,
	vocab: VocabularyRoster | null,
	nullLabel: string,
): string {
	return column.type === "game"
		? gameLabel(row, column.key)
		: valueLabel(row[column.key], column.type, vocab, nullLabel);
}

/**
 * A measure's value as an answer prints it. Integers keep their grouping
 * separators; an average keeps one decimal. Branching on the value rather
 * than on the measure's name, because a measure's key is not a promise about
 * its range.
 */
export function formatMeasure(value: string | number | null): string {
	if (value === null) return "—";
	const n = typeof value === "number" ? value : Number(value);
	if (!Number.isFinite(n)) return String(value);
	return Number.isInteger(n) ? n.toLocaleString() : n.toFixed(1);
}
