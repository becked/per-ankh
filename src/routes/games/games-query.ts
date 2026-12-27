// The /games URL vocabulary: which list, search, filters, sort and page a URL
// asks for, and the options each control offers. The controls and the loader
// share it, so the controls offer only values the loader parses.

import { resolve } from "$app/paths";
import type {
	GamesBrowseList,
	GamesBrowseOpts,
	GamesBrowseSort,
} from "$lib/api-cloud";
import { MAP_SIZES, mapScriptLabel, mapSizeLabel } from "$lib/map-settings";
import {
	compositionLabel,
	GAME_COMPOSITIONS,
	NATION_FACET_OPTIONS,
} from "$lib/stats/global-facets";
import { KNOWN_MAP_SCRIPTS } from "$lib/tournament/map-scripts-table";
import type { SelectOption } from "$lib/ui/types";
import { nationName } from "$lib/utils/formatting";

export interface GamesQuery extends GamesBrowseOpts {
	list: GamesBrowseList;
	sort: GamesBrowseSort;
	page: number;
}

export const SORT_OPTIONS: readonly {
	value: GamesBrowseSort;
	label: string;
}[] = [
	{ value: "date_desc", label: "Newest first" },
	{ value: "date_asc", label: "Oldest first" },
	{ value: "turns_desc", label: "Most turns" },
	{ value: "turns_asc", label: "Fewest turns" },
];

// Random is the setup's "pick a script" choice rather than a script, so the
// table leaves it out. Saves record it when the script was not resolved (#119).
const RANDOM_MAP_CLASS = "MAPCLASS_RANDOM";

// One option per script, under its zType: the Worker expands a script to every
// value it is stored under.
export const MAP_OPTIONS: readonly SelectOption[] = [
	...KNOWN_MAP_SCRIPTS.map((s) => s.value),
	RANDOM_MAP_CLASS,
]
	.map((value) => ({ value, label: mapScriptLabel(value) }))
	.sort((a, b) => a.label.localeCompare(b.label));

// The sizes the setup screen offers, smallest first, less its Random choice,
// which no save records.
export const SIZE_OPTIONS: readonly SelectOption[] = MAP_SIZES.filter(
	(value) => value !== "MAPSIZE_RANDOM",
).map((value) => ({ value, label: mapSizeLabel(value) }));

// The compositions and labels of the /stats slice selector and Explore's Game
// mode filter.
export const MODE_OPTIONS: readonly SelectOption[] = GAME_COMPOSITIONS.map(
	(value) => ({ value, label: compositionLabel(value) }),
);

export const NATION_OPTIONS: readonly SelectOption[] = NATION_FACET_OPTIONS.map(
	(n) => ({ value: n, label: nationName(n) }),
);

function isSort(value: string | null): value is GamesBrowseSort {
	return SORT_OPTIONS.some((o) => o.value === value);
}

// Values outside a control's options are dropped here, so the URL never asks
// the Worker for a list the page has no control to show.
export function parseGamesQuery(
	params: URLSearchParams,
	signedIn: boolean,
): GamesQuery {
	const pick = (key: string, options: readonly SelectOption[]) => {
		const value = params.get(key);
		return options.some((o) => o.value === value)
			? (value ?? undefined)
			: undefined;
	};
	const sort = params.get("sort");
	const page = Number(params.get("page"));
	const q = params.get("q")?.trim();
	return {
		// Yours needs a session. A signed-out visitor with a Yours link gets
		// Everyone, since the switch isn't there for them.
		list: signedIn && params.get("list") === "yours" ? "yours" : "everyone",
		q: q ? q : undefined,
		nation: pick("nation", NATION_OPTIONS),
		map: pick("map", MAP_OPTIONS),
		size: pick("size", SIZE_OPTIONS),
		mode: pick("mode", MODE_OPTIONS),
		sort: isSort(sort) ? sort : "date_desc",
		// A safe integer, as the Worker's parsePage reads it.
		page: Number.isSafeInteger(page) && page > 1 ? page : 1,
	};
}

// A page's URL: the current search with ?page= set, page 1 as no parameter.
export function gamesPageHref(search: URLSearchParams, n: number): string {
	const params = new URLSearchParams(search);
	if (n > 1) params.set("page", String(n));
	else params.delete("page");
	const qs = params.toString();
	return `${resolve("/games")}${qs ? `?${qs}` : ""}`;
}

// The page numbers to link: the first, the last, and two either side of the
// current one. `null` marks a gap.
export function gamesPageNumbers(
	current: number,
	count: number,
): (number | null)[] {
	const shown = new Set([1, count]);
	for (let n = current - 2; n <= current + 2; n++) {
		if (n >= 1 && n <= count) shown.add(n);
	}
	const sorted = [...shown].sort((a, b) => a - b);
	const out: (number | null)[] = [];
	for (const [i, n] of sorted.entries()) {
		if (i > 0 && n - sorted[i - 1] > 1) out.push(null);
		out.push(n);
	}
	return out;
}
