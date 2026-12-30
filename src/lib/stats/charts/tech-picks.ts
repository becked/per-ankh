// The groups and labels that TechPicksPanel draws. Uses relative imports so
// cloud's unit tests can import it.

import { TREE_TECHS } from "../../generated/tech-tree";
import { percentValue } from "../../utils/formatting";
import { techName } from "../../utils/game-names";
import type { ChartBundleCore } from "../types";

type TechPick = ChartBundleCore["techPicks"][number];

// The fewest times a card must be offered to be listed.
export const TECH_PICK_MIN_OFFERS = 100;

// Player.doTechsAvailable (Player.cs:20631) deals MAX_TECHS_AVAILABLE cards,
// which is 4, and the Oracle adds one. A card picked at random from four is
// taken a quarter of the time.
export const AVERAGE_PICK_RATE = 0.25;

export const PICK_LEVELS = [
	{ label: "Usually taken", min: 50 },
	{ label: "Often taken", min: 30 },
	{ label: "Sometimes taken", min: 15 },
	{ label: "Rarely taken", min: 0 },
] as const;
export type PickLevel = (typeof PICK_LEVELS)[number]["label"];

export interface TechPickRow extends TechPick {
	level: PickLevel;
}

// The level comes from the percentage the panel prints, so that a card shown as
// 30% is never listed under a level that ends below 30%.
export function pickLevel(rate: number): PickLevel {
	const percent = Math.round(percentValue(rate));
	return (PICK_LEVELS.find((l) => percent >= l.min) ?? PICK_LEVELS[3]).label;
}

const TREE = new Set(TREE_TECHS);

// The listed techs and bonus cards, each sorted by pick rate. They are separate
// because a passed-over tech can be offered again and a bonus card can't, so
// their rates don't compare. Player.discardTech (Player.cs:10615) removes a card
// with bTrash from the deck for good, and every bonus card in tech.xml has it.
export function techPickRows(bundle: Pick<ChartBundleCore, "techPicks">): {
	techs: TechPickRow[];
	bonusCards: TechPickRow[];
} {
	const rows = bundle.techPicks
		.filter((r) => r.drawn >= TECH_PICK_MIN_OFFERS)
		.map((r) => ({
			...r,
			level: pickLevel(r.rate),
		}))
		.sort(
			(a, b) =>
				b.rate - a.rate || techName(a.tech).localeCompare(techName(b.tech)),
		);
	return {
		techs: rows.filter((r) => TREE.has(r.tech)),
		bonusCards: rows.filter((r) => !TREE.has(r.tech)),
	};
}
