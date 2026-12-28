// A selection, client side: read out of the URL, written back to it.
//
// The selection lives entirely in the URL, as every other view-state here
// does, so a question is linkable and the back button walks the questions
// you asked. `canonicalQuery` mirrors `canonicalSelection`
// (cloud/src/query/select.ts) — params in a fixed order, filters sorted by key
// then operator, values sorted, defaults dropped — the way `global-facets.ts`
// mirrors the Worker's facet parsers. The mirror earns its keep at the edge:
// the response is stored under its query string, so two spellings of one
// question would be two entries and two scans of the corpus.
//
// Reading is deliberately *lenient* where the Worker's parse is strict. The
// Worker refuses a key it doesn't have, because dropping a filter there would
// widen the question. Here there is no question yet — this is the draft the
// builder edits — so a key the catalog no longer carries is dropped from the
// draft rather than failing the page, and the Worker's 400 (which the load
// surfaces) is what reports it.

import type {
	CatalogMeasure,
	CatalogSource,
	FilterOp,
	QueryCatalog,
	ValueType,
} from "./types";

export type QuerySort = "measure_desc" | "measure_asc" | "dimension_asc";

export const DEFAULT_SORT: QuerySort = "measure_desc";

// How each sort names itself. A total map rather than a lookup with a
// fallback, so adding one is a type error here until it has a label.
const SORT_LABELS: Readonly<Record<QuerySort, string>> = {
	measure_desc: "Highest first",
	measure_asc: "Lowest first",
	dimension_asc: "By name",
};

export const SORTS: readonly QuerySort[] = [
	"measure_desc",
	"measure_asc",
	"dimension_asc",
];

export function sortLabel(sort: QuerySort): string {
	return SORT_LABELS[sort];
}

const OP_LABELS: Readonly<Record<FilterOp, string>> = {
	in: "is",
	not_in: "is not",
	all: "includes all of",
	gte: "at least",
	lte: "at most",
};

// A date reads wrong under the generic comparisons: "played at least
// 2026-05-13" is not English. These two are the labels the `played_from` and
// `played_to` filters carried before one key with both operators replaced
// them, so the words on screen haven't changed.
const DATE_OP_LABELS: Readonly<Partial<Record<FilterOp, string>>> = {
	gte: "on or after",
	lte: "on or before",
};

export function opLabel(op: FilterOp, type?: ValueType): string {
	return (type === "date" ? DATE_OP_LABELS[op] : undefined) ?? OP_LABELS[op];
}

export interface DraftFilter {
	key: string;
	op: FilterOp;
	values: string[];
}

export interface Draft {
	source: string;
	dimensions: string[];
	measure: string;
	// What counts toward a share measure's percentage, and whether each row
	// shows its share of the rows' total. Both stay in the draft when the
	// measure changes to one that does not take them. `appliedShare` and
	// `appliedOfTotal` read what the URL carries.
	share: DraftFilter[];
	ofTotal: boolean;
	filters: DraftFilter[];
	sort: QuerySort;
	limit: number;
}

const FILTER_SEPARATOR = ":";
const VALUE_SEPARATOR = ",";

const PLAYED_FILTER_KEY = "played";

/**
 * The opening date of a window that many months back, as YYYY-MM-DD.
 *
 * Mirrors `periodCutoff` (cloud/src/games-scope.ts) so "the last six months"
 * opens on the same day here and on /stats, clamp included: setting the month
 * alone would land on a date the target month does not have and JS rolls that
 * forward, so six months before 31 August would open on 3 March — three days
 * late — rather than on 28 February.
 *
 * Resolved to a fixed date rather than carried as a relative token, because
 * the selection IS the URL here. A link that said "last 6 months" would answer
 * a different question each month under one address, and the edge would key
 * both answers to that one string.
 */
export function recentCutoff(months: number): string {
	const now = new Date();
	const year = now.getUTCFullYear();
	const month = now.getUTCMonth() - months;
	// Day 0 of the following month is the last day of this one.
	const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
	const day = Math.min(now.getUTCDate(), lastDay);
	return new Date(Date.UTC(year, month, day)).toISOString().slice(0, 10);
}

// The windows the date filter's dropdown offers, and the one a fresh draft
// opens on. Old World changes between releases, so a question asked of the
// whole corpus is partly a question about a game that no longer exists — and
// the last six months is 633 of the 851 public matches, so the narrowing costs
// about a quarter of the corpus rather than most of it.
//
// Widest first, the order GLOBAL_PERIODS lists the /stats windows in. "All
// time" is the row with no bound on it rather than a month count, so it is not
// a member here.
export const RECENT_WINDOW_MONTHS: readonly number[] = [12, 6];
const DEFAULT_WINDOW_MONTHS = 6;

// Every source that reaches a seat carries AI seats too, and almost every
// question put to one is about people. So a draft that lands on any of them
// opens with the human filter already on, as a chip the reader can see and
// remove — rather than as a rule compiled into the corpus, which would make
// "how often does the AI win" unaskable. Both defaults are keyed off the
// filters the source actually carries rather than off a list of source keys,
// so a source added later is seeded by what it can reach.
//
// Only a *draft* gets these. `draftFromParams` stays literal, because a URL
// with no filter is how somebody shares the question that includes AI seats,
// or the one that reaches back past the window.
const HUMAN_FILTER: DraftFilter = { key: "is_human", op: "in", values: ["1"] };

/** The filters a draft opens with when it lands on this source. */
export function defaultFiltersFor(source: CatalogSource): DraftFilter[] {
	const has = (key: string): boolean =>
		source.filters.some((f) => f.key === key);
	const filters: DraftFilter[] = [];
	if (has(HUMAN_FILTER.key)) {
		filters.push({ ...HUMAN_FILTER, values: [...HUMAN_FILTER.values] });
	}
	if (has(PLAYED_FILTER_KEY)) {
		filters.push({
			key: PLAYED_FILTER_KEY,
			op: "gte",
			values: [recentCutoff(DEFAULT_WINDOW_MONTHS)],
		});
	}
	return filters;
}

/** The first source in the catalog, as the draft a visitor with no URL gets. */
export function emptyDraft(catalog: QueryCatalog): Draft {
	const source = catalog.sources[0];
	return {
		source: source.key,
		dimensions: [],
		measure: source.measures[0].key,
		share: [],
		ofTotal: false,
		filters: defaultFiltersFor(source),
		sort: DEFAULT_SORT,
		limit: catalog.limits.default_rows,
	};
}

function sourceOf(catalog: QueryCatalog, key: string | null): CatalogSource {
	return catalog.sources.find((s) => s.key === key) ?? catalog.sources[0];
}

/** What a measure is called beside these groupings. */
export function measureLabel(
	measure: CatalogMeasure,
	source: CatalogSource,
	dimensions: readonly string[],
): string {
	const perGame = source.dimensions.some(
		(d) => d.type === "game" && dimensions.includes(d.key),
	);
	return (perGame ? measure.label_per_game : null) ?? measure.label;
}

function measureOf(
	draft: Draft,
	catalog: QueryCatalog,
): CatalogMeasure | undefined {
	return catalog.sources
		.find((s) => s.key === draft.source)
		?.measures.find((m) => m.key === draft.measure);
}

/** The share conditions, where the draft's measure takes them. */
export function appliedShare(
	draft: Draft,
	catalog: QueryCatalog,
): DraftFilter[] {
	return measureOf(draft, catalog)?.share ? draft.share : [];
}

/**
 * Whether the draft can show each row's share of the rows' total. The Worker
 * refuses it with no grouping, where the one row is the total.
 */
export function canShowOfTotal(draft: Draft, catalog: QueryCatalog): boolean {
	return (
		draft.dimensions.length > 0 && measureOf(draft, catalog)?.adds_up === true
	);
}

/** Whether the draft shows each row's share of the rows' total. */
export function appliedOfTotal(draft: Draft, catalog: QueryCatalog): boolean {
	return draft.ofTotal && canShowOfTotal(draft, catalog);
}

function readFilters(
	catalog: QueryCatalog,
	source: CatalogSource,
	raws: readonly string[],
): DraftFilter[] {
	const filters: DraftFilter[] = [];
	for (const raw of raws) {
		const parts = raw.split(FILTER_SEPARATOR);
		if (parts.length !== 3) continue;
		const [key, op, values] = parts;
		const spec = source.filters.find((f) => f.key === key);
		if (!spec || !spec.ops.includes(op as FilterOp)) continue;
		filters.push({
			key,
			op: op as FilterOp,
			values: values.split(VALUE_SEPARATOR).filter((v) => v !== ""),
		});
	}
	return filters.slice(0, catalog.limits.max_filters);
}

/**
 * Read a draft out of a URL's params, keeping only what this catalog carries.
 *
 * A measure is required for a selection to mean anything, so one the source
 * doesn't have falls back to its first — which is also what makes switching
 * source in the builder a one-click operation rather than an invalid state.
 */
export function draftFromParams(
	catalog: QueryCatalog,
	params: URLSearchParams,
): Draft {
	const source = sourceOf(catalog, params.get("source"));

	const measureKey = params.get("measure");
	const measure =
		source.measures.find((m) => m.key === measureKey) ?? source.measures[0];

	const dimensions = (params.get("dim")?.split(VALUE_SEPARATOR) ?? [])
		.filter((key) => source.dimensions.some((d) => d.key === key))
		.slice(0, catalog.limits.max_dimensions);

	const sortRaw = params.get("sort");
	let sort = SORTS.includes(sortRaw as QuerySort)
		? (sortRaw as QuerySort)
		: DEFAULT_SORT;
	if (sort === "dimension_asc" && dimensions.length === 0) sort = DEFAULT_SORT;

	const limitRaw = Number(params.get("limit"));
	const limit =
		Number.isInteger(limitRaw) && limitRaw >= 1
			? Math.min(limitRaw, catalog.limits.max_rows)
			: catalog.limits.default_rows;

	return {
		source: source.key,
		dimensions,
		measure: measure.key,
		share: readFilters(catalog, source, params.getAll("share")),
		ofTotal: ["1", "true"].includes(params.get("of_total") ?? ""),
		filters: readFilters(catalog, source, params.getAll("f")),
		sort,
		limit,
	};
}

/**
 * The one spelling of a draft, as a query string.
 *
 * Mirrors `canonicalSelection` in the Worker, down to leaving the two
 * separators unescaped: both are legal in a query string, and a URL whose
 * whole job is to be pasted somewhere reads better without `%3A` in it.
 *
 * A filter with no values is dropped rather than sent: the builder adds a
 * filter row before anything has been typed into it, and an empty one is a
 * row the person is still filling in, not a question about the empty string.
 */
export function canonicalQuery(draft: Draft, catalog: QueryCatalog): string {
	const params = new URLSearchParams();
	params.set("source", draft.source);
	if (draft.dimensions.length > 0) {
		params.set("dim", draft.dimensions.join(VALUE_SEPARATOR));
	}
	params.set("measure", draft.measure);
	const appendFilters = (name: string, list: readonly DraftFilter[]): void => {
		const filled = list
			.filter((f) => f.values.length > 0)
			.sort((a, b) => a.key.localeCompare(b.key) || a.op.localeCompare(b.op));
		for (const f of filled) {
			params.append(
				name,
				[f.key, f.op, [...f.values].sort().join(VALUE_SEPARATOR)].join(
					FILTER_SEPARATOR,
				),
			);
		}
	};
	appendFilters("share", appliedShare(draft, catalog));
	if (appliedOfTotal(draft, catalog)) params.set("of_total", "1");
	appendFilters("f", draft.filters);
	if (draft.sort !== DEFAULT_SORT) params.set("sort", draft.sort);
	if (draft.limit !== catalog.limits.default_rows) {
		params.set("limit", String(draft.limit));
	}
	return params.toString().replace(/%3A/g, ":").replace(/%2C/g, ",");
}

/** Whether this filter takes one bound rather than a set of values. */
export function isRangeOp(op: FilterOp): boolean {
	return op === "gte" || op === "lte";
}

/**
 * Whether a filter row can be sent as it stands. A range bound is one value by
 * definition — the Worker refuses two rather than taking the first — so the
 * builder holds the row to that here instead of letting it 400.
 *
 * A date row is the exception. Its control is a closed list of windows with
 * "All time" among them, so an empty one is a selection somebody made rather
 * than a row they are still filling in: `canonicalQuery` drops it and the rest
 * of the draft is still askable. Two values on one is still unaskable, because
 * that is a URL the Worker refuses rather than anything the list can produce.
 */
export function filterIsComplete(
	filter: DraftFilter,
	type?: ValueType,
): boolean {
	if (type === "date") return filter.values.length <= 1;
	return isRangeOp(filter.op)
		? filter.values.length === 1
		: filter.values.length > 0;
}
