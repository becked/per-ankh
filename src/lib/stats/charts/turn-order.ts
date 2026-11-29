// Turn order tab: how the focal seats fared by where they sat in the turn
// order (issue #390), wins split by the victory they were won with.
//
// The bundle carries cells — one per composition × turn style × opening ×
// position — and the panel's selection sums the ones it keeps, so every
// combination of the composition switch and the two chip groups is answered
// from the bundle in hand.

import { getSeriesColor, tooltipHeading } from "$lib/config";
import type { ChartOption } from "$lib/echarts";
import { SETUP_VALUE_ORDER } from "$lib/generated/setup-value-order";
import { VICTORY_ORDERING } from "$lib/generated/victory-ordering";
import { setupValueName } from "$lib/map-settings";
import {
	formatEnum,
	formatFraction,
	formatInteger,
} from "$lib/utils/formatting";
import { GAME_COMPOSITIONS } from "../global-facets";
import { TURN_ORDER_POSITIONS, turnOrderPositionLabel } from "../turn-order";
import type { TurnOrderCell, TurnOrderPosition } from "../types";
import { winLossStackedOption, type WinLossRow } from "./helpers";

export type TurnOrderComposition = TurnOrderCell["composition"];

// The chip key for a cell whose style or opening the blob could not record.
// It is a value of its own on both chip groups, and the chips need a string
// for it; no TURNSTYLE_ token is spelled this way. Its label is Explore's for
// the same NULL (QueryResults.svelte).
const UNKNOWN = "unknown";
const NOT_RECORDED = "Not recorded";

export type OpeningKey = "yes" | "no" | typeof UNKNOWN;

export interface TurnOrderSelection {
	composition: TurnOrderComposition;
	// A turn-style chip key, or null for every style.
	turnStyle: string | null;
	// An opening chip key, or null for every opening.
	opening: OpeningKey | null;
}

export interface TurnOrderChip<K extends string> {
	key: K;
	label: string;
}

const styleKey = (style: string | null): string => style ?? UNKNOWN;

const openingKey = (opening: boolean | null): OpeningKey =>
	opening === null ? UNKNOWN : opening ? "yes" : "no";

const OPENING_CHIPS: readonly TurnOrderChip<OpeningKey>[] = [
	{ key: "yes", label: "Yes" },
	{ key: "no", label: "No" },
	{ key: UNKNOWN, label: NOT_RECORDED },
];

// The compositions the bundle has cells for, widest first — the /stats slice
// selector's order.
export function turnOrderCompositions(
	cells: readonly TurnOrderCell[],
): TurnOrderComposition[] {
	return GAME_COMPOSITIONS.filter((c) =>
		cells.some((cell) => cell.composition === c),
	);
}

// The turn styles one composition's cells carry, in the setup screen's order
// and under the game's names for them ("Strict (Players)", not "Strict").
// Not recorded goes last.
export function turnStyleChips(
	cells: readonly TurnOrderCell[],
	composition: TurnOrderComposition,
): TurnOrderChip<string>[] {
	const present = new Set(
		cells
			.filter((c) => c.composition === composition)
			.map((c) => styleKey(c.turn_style)),
	);
	const order = SETUP_VALUE_ORDER["TURNSTYLE_"] ?? [];
	const rank = (key: string): number => {
		if (key === UNKNOWN) return Number.MAX_SAFE_INTEGER;
		const i = order.indexOf(key);
		// A style the bake does not list sorts after the ones it does.
		return i === -1 ? order.length : i;
	};
	return [...present]
		.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
		.map((key) => ({
			key,
			label: key === UNKNOWN ? NOT_RECORDED : setupValueName(key, "TURNSTYLE_"),
		}));
}

export function openingChips(
	cells: readonly TurnOrderCell[],
	composition: TurnOrderComposition,
): TurnOrderChip<OpeningKey>[] {
	const present = new Set(
		cells
			.filter((c) => c.composition === composition)
			.map((c) => openingKey(c.simultaneous_opening)),
	);
	return OPENING_CHIPS.filter((chip) => present.has(chip.key));
}

export interface TurnOrderRow extends WinLossRow {
	key: TurnOrderPosition;
	// Wins by victory type; the values sum to `wins`.
	victories: Record<string, number>;
}

// One row per position the selection has seats at, in turn order. A duel has
// no seat between its two, so it has two rows.
export function turnOrderRows(
	cells: readonly TurnOrderCell[],
	sel: TurnOrderSelection,
): TurnOrderRow[] {
	const kept = cells.filter(
		(c) =>
			c.composition === sel.composition &&
			(sel.turnStyle === null || styleKey(c.turn_style) === sel.turnStyle) &&
			(sel.opening === null ||
				openingKey(c.simultaneous_opening) === sel.opening),
	);
	return TURN_ORDER_POSITIONS.flatMap((position) => {
		let games = 0;
		let wins = 0;
		const victories: Record<string, number> = {};
		for (const c of kept) {
			if (c.position !== position) continue;
			games += c.games;
			wins += c.wins;
			for (const [victory, n] of Object.entries(c.victories)) {
				victories[victory] = (victories[victory] ?? 0) + n;
			}
		}
		if (games === 0) return [];
		return [{ key: position, games, wins, rate: wins / games, victories }];
	});
}

const victoryLabel = (victory: string): string =>
	formatEnum(victory, "VICTORY_");

// Every victory type the rows carry, in the victory screen's order
// (VICTORY_ORDERING), with any type that list lacks after it.
function victoryKeys(rows: readonly TurnOrderRow[]): string[] {
	const present = new Set(rows.flatMap((r) => Object.keys(r.victories)));
	const known = VICTORY_ORDERING.filter((v) => present.has(v));
	const extra = [...present].filter((v) => !VICTORY_ORDERING.includes(v));
	return [...known, ...extra.sort()];
}

// A victory type's segment colour, keyed to its place in the full ordering
// rather than among the types present, so a type keeps its colour as the
// chips change what the chart holds.
function victoryColor(victory: string): string {
	const i = VICTORY_ORDERING.indexOf(victory);
	return getSeriesColor(i === -1 ? VICTORY_ORDERING.length : i);
}

// The chart's own title. It titles itself, as the Game length histogram does,
// because both surfaces render it bare: the stats catalog and the tournament
// stats page.
export const TURN_ORDER_TITLE = "Turn order";

// The shared outcome bar, kept in turn order, with the wins segment split by
// victory type. `countLabel` names one sample, which follows the bundle's
// focal mode and is the caller's to name: a game on a profile, a player on
// /stats and a tournament.
export function turnOrderOption(
	rows: readonly TurnOrderRow[],
	countLabel = "Games",
): ChartOption {
	return winLossStackedOption({
		rows: [...rows],
		label: turnOrderPositionLabel,
		title: TURN_ORDER_TITLE,
		keepOrder: true,
		winsBy: {
			keys: victoryKeys(rows),
			label: victoryLabel,
			color: victoryColor,
			wins: (row, victory) => row.victories[victory] ?? 0,
		},
		barLabel: (row) => `${countLabel}: ${formatInteger(row.games)}`,
		tooltipFormatter: (row) => {
			const lines = [`Wins: ${formatFraction(row.wins, row.games, row.rate)}`];
			for (const victory of victoryKeys([row])) {
				lines.push(
					`${victoryLabel(victory)}: ${formatInteger(row.victories[victory])}`,
				);
			}
			return (
				tooltipHeading(turnOrderPositionLabel(row.key)) + lines.join("<br/>")
			);
		},
	});
}
