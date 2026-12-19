// Turn order tab: how the focal seats fared by where they sat in the turn
// order (issue #390), wins split by the victory they were won with.
//
// The bundle carries cells — one per composition × turn style × position —
// and the panel's selection sums the ones it keeps, so every
// combination of the composition switch and the turn-style dropdown is
// answered from the bundle in hand.

import { tooltipHeading } from "$lib/config";
import type { ChartOption } from "$lib/echarts";
import { SETUP_VALUE_ORDER } from "$lib/generated/setup-value-order";
import { VICTORY_ORDERING } from "$lib/generated/victory-ordering";
import { YIELD_COLORS } from "$lib/generated/yield-colors";
import { setupValueName } from "$lib/map-settings";
import type { SelectOption } from "$lib/ui/types";
import {
	escapeHtml,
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

// The dropdown's every-style option. It has a value of its own rather than
// Select's placeholderValue, because the trigger dims the placeholder as if
// nothing were chosen, and All is a choice. The panel maps it to a null
// turnStyle. No TURNSTYLE_ token is spelled this way.
export const ALL_TURN_STYLES = "all";
const ALL_STYLES: SelectOption = { value: ALL_TURN_STYLES, label: "All" };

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

// A victory type under the game's full name, "Conquest Victory": the third
// form of TEXT_VICTORY_CONQUEST and its siblings (text-infos.xml). The legend
// and the tooltip both read it, so the two name a type the same way.
const victoryLabel = (victory: string): string =>
	`${formatEnum(victory, "VICTORY_")} Victory`;

// Every victory type the rows carry, in the victory screen's order
// (VICTORY_ORDERING), with any type that list lacks after it.
function victoryKeys(rows: readonly TurnOrderRow[]): string[] {
	const present = new Set(rows.flatMap((r) => Object.keys(r.victories)));
	const known = VICTORY_ORDERING.filter((v) => present.has(v));
	const extra = [...present].filter((v) => !VICTORY_ORDERING.includes(v));
	return [...known, ...extra.sort()];
}

// Each victory type's segment colour: a fixed YIELD_COLORS entry, so a type
// keeps its colour whatever the selection holds. Losses stay LOSS_COLOR, the
// red every win/loss chart uses. SERIES_COLORS (the law and tech charts'
// palette) holds these entries too, but they were checked against each
// other and the loss red on their own, below, so they don't follow a
// change to that list.
//
// Picked by how often each type wins. The four common types (Conquest,
// Points, Ambition, Double) and the loss red sit at least 0.085 apart in
// OKLab, taking the worse of normal and deuteranopic vision. Food is left out:
// under deuteranopia it is 0.027 from the loss red. The rare types take what
// is left, so Alliance's Civics is 0.073 from the red.
const VICTORY_COLORS: Readonly<Record<string, string>> = {
	VICTORY_CONQUEST: YIELD_COLORS.YIELD_SCIENCE,
	VICTORY_POINTS: YIELD_COLORS.YIELD_HAPPINESS,
	VICTORY_AMBITION: YIELD_COLORS.YIELD_STONE,
	VICTORY_DOUBLE: YIELD_COLORS.YIELD_IRON,
	VICTORY_TIME: YIELD_COLORS.YIELD_WOOD,
	VICTORY_ALLIANCE: YIELD_COLORS.YIELD_CIVICS,
};

// A type VICTORY_ORDERING does not list, such as VICTORY_CAMPAIGN_EPIC.
const OTHER_VICTORY_COLOR = YIELD_COLORS.YIELD_DISCONTENT;

function victoryColor(victory: string): string {
	return VICTORY_COLORS[victory] ?? OTHER_VICTORY_COLOR;
}

// The chart's own title. It titles itself, as the Game length histogram does,
// because both surfaces render it bare: the stats catalog and the tournament
// stats page.
export const TURN_ORDER_TITLE = "Turn order";

// A row's label. A duel's last turn is its second, and "Last turn" there
// reads as the game's final turn, so the duel names it by number.
function positionLabel(
	composition: TurnOrderComposition,
): (position: string) => string {
	return (position) =>
		composition === "duel" && position === "last"
			? "Second turn"
			: turnOrderPositionLabel(position);
}

// The shared outcome bar, kept in turn order, with the wins segment split by
// victory type. `countLabel` names one sample, which follows the bundle's
// focal mode and is the caller's to name: a game on a profile, a player on
// /stats and a tournament.
export function turnOrderOption(
	rows: readonly TurnOrderRow[],
	composition: TurnOrderComposition,
	countLabel = "Games",
): ChartOption {
	const label = positionLabel(composition);
	return winLossStackedOption({
		rows: [...rows],
		label,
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
			// A victory type is the save's own string, and the upload takes any.
			return (
				tooltipHeading(label(row.key)) + lines.map(escapeHtml).join("<br/>")
			);
		},
	});
}
