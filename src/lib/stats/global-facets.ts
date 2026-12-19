// The /stats selection vocabulary, client side: the composition slice, the
// nation facet and the recency window that together name one global corpus.
//
// The Worker parses all three params forgivingly (games-scope.ts —
// parseSliceParam, parseNationParam, parsePeriodParam): a stale bookmark, a
// hand-edited URL, or a slice this version no longer has gets an answer rather
// than a 400. A well-formed nation token that names no nation selects no
// games, so that answer can be empty.
// The page has to land on the same answer the Worker did, or the facet
// controls would light a selection the payload isn't for — so the parse is
// mirrored here, the way profileScope mirrors parseScopeParam.

// Relative imports rather than `$lib`, because the Worker imports the Game mode
// labels below across the package boundary ($lib/query/vocabulary-rosters) and
// has no `$lib` alias.
import { BASE_NATIONS } from "../generated/civilization-colors";
import { nationName } from "../utils/formatting";
import type { GlobalPeriod, GlobalSlice } from "./types";

// How each slice names itself. A total map rather than a lookup with a
// fallback, so adding a slice to GlobalSlice is a type error here until it
// has a label.
const GLOBAL_SLICE_LABELS: Readonly<Record<GlobalSlice, string>> = {
	all: "All public games",
	duel: "Multiplayer duels",
	ffa: "Multiplayer FFA",
	single_player: "Single-player",
};

// The compositions, widest-first, without the whole-corpus slice in front of
// them. Exported because the ad-hoc query builder's Game mode filter offers
// exactly these ($lib/query/vocabularies): its "no filter" is an empty filter
// row rather than a value, so it has no use for "all", where this selector
// needs one.
export const GAME_COMPOSITIONS: readonly Exclude<GlobalSlice, "all">[] = [
	"duel",
	"ffa",
	"single_player",
];

// Selector order: the whole corpus first, then the compositions widest-first.
// The three compositions don't partition the corpus — a 2-human game with any
// AI is too few humans for FFA, too many for single-player and too many
// players for a duel — which is why "All public games" is a slice of its own
// rather than the union of the other three.
export const GLOBAL_SLICES: readonly GlobalSlice[] = [
	"all",
	...GAME_COMPOSITIONS,
];

// Mirrors DEFAULT_GLOBAL_SLICE in cloud/src/games-scope.ts. Duels, not "all":
// 94% of the public corpus is 1v1, so the all-public numbers *are* the duel
// numbers, and landing on the label that describes the distribution beats
// landing on a superset whose name implies a breadth it doesn't have.
export const DEFAULT_GLOBAL_SLICE: GlobalSlice = "duel";

export function globalSliceLabel(slice: GlobalSlice): string {
	return GLOBAL_SLICE_LABELS[slice];
}

// The same labels, reached from a value the compiler typed as a bare string:
// an Explore Game mode filter value arrives off the wire, so it is looked up
// rather than asserted into GlobalSlice. A value naming no composition is
// refused by the Worker before it can reach a chip, so the fallback is
// unreachable and here only to keep this a lookup.
export function compositionLabel(value: string): string {
	return GLOBAL_SLICE_LABELS[value as GlobalSlice] ?? value;
}

export function parseGlobalSlice(raw: string | null): GlobalSlice {
	return raw !== null && GLOBAL_SLICES.includes(raw as GlobalSlice)
		? (raw as GlobalSlice)
		: DEFAULT_GLOBAL_SLICE;
}

// The recency window: how recently the game was PLAYED, from games.save_date
// rather than from the upload date — an old save uploaded last week is
// old-meta evidence whatever its created_at says. Mirrors parsePeriodParam /
// DEFAULT_GLOBAL_PERIOD in cloud/src/games-scope.ts, for the same reason the
// slice parse is mirrored.
//
// A total map, like the slice labels above and for the same reason: adding a
// window to GlobalPeriod is a type error here until it has a label.
const GLOBAL_PERIOD_LABELS: Readonly<Record<GlobalPeriod, string>> = {
	all: "All time",
	"12m": "Last 12 months",
	"6m": "Last 6 months",
};

// Widest first, like the slices.
export const GLOBAL_PERIODS: readonly GlobalPeriod[] = ["all", "12m", "6m"];

export const DEFAULT_GLOBAL_PERIOD: GlobalPeriod = "all";

export function globalPeriodLabel(period: GlobalPeriod): string {
	return GLOBAL_PERIOD_LABELS[period];
}

export function parseGlobalPeriod(raw: string | null): GlobalPeriod {
	return raw !== null && GLOBAL_PERIODS.includes(raw as GlobalPeriod)
		? (raw as GlobalPeriod)
		: DEFAULT_GLOBAL_PERIOD;
}

// The nations the facet offers: the playable roster, read off the baked list
// of the nations Infos/nation.xml defines. The colour tables also cover the
// campaign nations, which is why the roster is a separate export — a facet
// built from the colour keys would offer 12 more options than the roster has.
//
// Not the nations seated in the current selection, which is what the user
// page's nation chip reads off its bundle. A faceted bundle reports only the
// nation it was faceted to (the facet narrows the focal seats, so
// `bundle.nations` holds exactly that one), so the option list can't come from
// the payload — and fetching the unfaceted slice alongside it, just for the
// list, would double what the page spends against a budget denominated in one
// read per page load.
//
// A nation with no seat in the selected slice is therefore offerable, and
// selecting it resolves to an empty corpus: the page shows its empty state
// rather than charts. That is the cost of not paying for a second read.
export const NATION_FACET_OPTIONS: readonly string[] = [...BASE_NATIONS].sort(
	(a, b) => nationName(a).localeCompare(nationName(b)),
);

// Parse ?nation= into a facet selection. Stricter than the Worker's shape
// check, deliberately: an off-roster token passes its regex and then selects
// no game at all, so honouring one here would leave the control reading "All
// nations" over an empty bundle. Unknown → no facet, the view a bare /stats
// serves.
export function parseNationFacet(raw: string | null): string | null {
	return raw !== null && NATION_FACET_OPTIONS.includes(raw) ? raw : null;
}

// How a selection names itself in prose — the page title and its description.
export function globalSelectionLabel(
	slice: GlobalSlice,
	nation: string | null,
	period: GlobalPeriod,
): string {
	const parts = [globalSliceLabel(slice)];
	if (nation !== null) parts.unshift(nationName(nation));
	// The default window is the whole corpus, which the slice label already
	// describes — naming it would read as a narrowing that isn't there.
	if (period !== DEFAULT_GLOBAL_PERIOD) {
		parts.push(globalPeriodLabel(period).toLowerCase());
	}
	return parts.join(" · ");
}
