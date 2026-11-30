// Turn order tab: how the focal seats fared by where they sat in the turn
// order (issue #390), wins split by the victory they were won with.
//
// The bundle carries cells — one per composition × turn style × position —
// and the panel's selection sums the ones it keeps, so every
// combination of the composition switch and the turn-style dropdown is
// answered from the bundle in hand.

import { getSeriesColor, tooltipHeading } from "$lib/config";
import type { ChartOption } from "$lib/echarts";
import { SETUP_VALUE_ORDER } from "$lib/generated/setup-value-order";
import { VICTORY_ORDERING } from "$lib/generated/victory-ordering";
import { setupValueName } from "$lib/map-settings";
import type { SelectOption } from "$lib/ui/types";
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

// The option value for a cell whose style the blob could not record. It is an
// option of its own in the turn-style dropdown, and the dropdown needs a
// string for it; no TURNSTYLE_ token is spelled this way. Its label is
// Explore's for the same NULL (QueryResults.svelte).
const UNKNOWN = "unknown";
const NOT_RECORDED = "Not recorded";

// The dropdown's every-style option. Its value is Select's placeholderValue,
// which the dropdown hands back as null.
const ALL_STYLES: SelectOption = { value: "", label: "All" };

export interface TurnOrderSelection {
	composition: TurnOrderComposition;
	// A turn-style option value, or null for every style.
	turnStyle: string | null;
}

const styleKey = (style: string | null): string => style ?? UNKNOWN;

// The compositions the bundle has cells for, widest first — the /stats slice
// selector's order.
export function turnOrderCompositions(
	cells: readonly TurnOrderCell[],
): TurnOrderComposition[] {
	return GAME_COMPOSITIONS.filter((c) =>
		cells.some((cell) => cell.composition === c),
	);
}

// The every-style option, then the turn styles one composition's cells carry,
// in the setup screen's order and under the game's names for them
// ("Strict (Players)", not "Strict"). Not recorded goes last.
export function turnStyleOptions(
	cells: readonly TurnOrderCell[],
	composition: TurnOrderComposition,
): SelectOption[] {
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
	const styles = [...present]
		.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
		.map((key) => ({
			value: key,
			label: key === UNKNOWN ? NOT_RECORDED : setupValueName(key, "TURNSTYLE_"),
		}));
	return [ALL_STYLES, ...styles];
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
			(sel.turnStyle === null || styleKey(c.turn_style) === sel.turnStyle),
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
