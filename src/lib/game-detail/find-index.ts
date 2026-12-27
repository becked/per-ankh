// What "Find in this game" lists and searches: each tab with the charts and
// tables this game has, and the named things in the game's tables. A named
// thing opens the chart or table that holds it, not its row.
import { WONDER_CULTURE_PREREQ } from "$lib/generated/wonders";
import type { FullGameData } from "$lib/parser/types";
import {
	cityName,
	formatEnum,
	turnLabel,
	unitName,
} from "$lib/utils/formatting";
import {
	GAME_TABS,
	tableAnchor,
	type FindTarget,
	type GameTabId,
} from "./game-tabs.svelte";
import {
	cityOwner,
	improvementDisplayName,
	lawAdoptions,
	ownedByPlayer,
	techName,
	type DetailPlayer,
} from "./helpers";
import type { TabBlock } from "./overview-blocks";
import { specialistInfo, specialistName } from "./specialists";
import { tabBlocks } from "./tab-blocks";

export type FindEntry = {
	key: string;
	label: string;
	/** Who has it and when or how many, such as "Greece Turn 55". */
	detail: string;
	aliases: readonly string[];
	target: FindTarget;
};

/** One tab: itself, its charts and tables, then the named things it holds. */
export type FindGroup = {
	id: GameTabId;
	label: string;
	entries: FindEntry[];
};

export function tabTop(tab: GameTabId): FindTarget {
	return { tab, anchor: null, view: null };
}

/** Every tab in display order, with the charts and tables this game has. */
export function chartGroups(
	game: FullGameData,
	players: DetailPlayer[],
): FindGroup[] {
	return GAME_TABS.map(({ id, label }) => ({
		id,
		label,
		entries: Object.entries<TabBlock>(tabBlocks(id, game, players))
			.filter(([, block]) => block.shows)
			.map(([blockId, { title, anchor, view, aliases }]) => ({
				key: `${id}:${blockId}`,
				label: title,
				detail: "",
				aliases,
				target: { tab: id, anchor, view },
			})),
	}));
}

/**
 * One entry per distinct thing, by name, listing each player who has it in
 * player order: "Greece Turn 19, Hatti Turn 40".
 */
function ownedEntries<T>(
	rows: T[],
	players: DetailPlayer[],
	target: FindTarget,
	read: {
		playerId: (row: T) => number | null | undefined;
		nation: (row: T) => string | null;
		id: (row: T) => string;
		label: (id: string) => string;
		/** What one player's rows for the thing add up to. */
		amount: (rows: T[]) => string;
	},
): FindEntry[] {
	const details = new Map<string, string[]>();
	for (const player of players) {
		const byId = new Map<string, T[]>();
		for (const row of ownedByPlayer(rows, player, read.playerId, read.nation)) {
			const id = read.id(row);
			const held = byId.get(id);
			if (held) held.push(row);
			else byId.set(id, [row]);
		}
		for (const [id, held] of byId) {
			const parts = details.get(id) ?? [];
			parts.push(`${player.label} ${read.amount(held)}`);
			details.set(id, parts);
		}
	}
	return byLabel(
		[...details].map(([id, parts]) => ({
			key: `${target.tab}:${id}`,
			label: read.label(id),
			detail: parts.join(", "),
			aliases: [],
			target,
		})),
	);
}

function byLabel(entries: FindEntry[]): FindEntry[] {
	return entries.sort((a, b) => a.label.localeCompare(b.label));
}

function cityEntries(game: FullGameData, players: DetailPlayer[]): FindEntry[] {
	return byLabel(
		game.city_statistics.cities.map((city) => {
			const owner = players.find(
				(p) =>
					ownedByPlayer(
						[city],
						p,
						(c) => c.owner_player_xml_id,
						(c) => c.owner_nation,
					).length > 0,
			);
			const holder =
				owner?.label ?? cityOwner(city.owner_nation, city.tribe).label;
			return {
				key: `cities:${city.city_id}`,
				label: cityName(city.city_name),
				detail: `${holder} ${turnLabel(city.founded_turn)}`,
				aliases: [],
				target: tabTop("cities"),
			};
		}),
	);
}

/** The named things in the game's tables, by the tab that holds each. */
function namedEntries(
	game: FullGameData,
	players: DetailPlayer[],
): Partial<Record<GameTabId, FindEntry[]>> {
	const { byTurn } = tabBlocks("techs", game, players);
	const { produced } = tabBlocks("military", game, players);
	const { improvements: everyImprovement } = tabBlocks(
		"economy",
		game,
		players,
	);
	const at = (tab: GameTabId, anchor: string): FindTarget => ({
		tab,
		anchor,
		view: null,
	});
	const { improvements } = game.improvement_data;

	return {
		wonders: ownedEntries(game.player_wonders, players, tabTop("wonders"), {
			playerId: (w) => w.player_id,
			nation: (w) => w.nation,
			id: (w) => w.wonder,
			label: improvementDisplayName,
			amount: ([w]) => turnLabel(w.completed_turn),
		}),
		techs: ownedEntries(
			game.completed_techs,
			players,
			at("techs", byTurn.anchor),
			{
				playerId: (t) => t.player_id,
				nation: (t) => t.nation,
				id: (t) => t.tech,
				label: techName,
				amount: ([t]) => turnLabel(t.completed_turn),
			},
		),
		laws: ownedEntries(
			lawAdoptions(game.law_adoption_history),
			players,
			at("laws", tableAnchor("laws")),
			{
				playerId: (l) => l.player_id,
				nation: (l) => l.nation,
				id: (l) => l.law,
				label: (law) => formatEnum(law, "LAW_"),
				amount: ([l]) => turnLabel(l.adopted_turn),
			},
		),
		military: ownedEntries(
			game.units_produced,
			players,
			at("military", produced.anchor),
			{
				playerId: (u) => u.player_id,
				nation: (u) => u.nation,
				id: (u) => u.unit_type,
				label: unitName,
				amount: (rows) => String(rows.reduce((sum, u) => sum + u.count, 0)),
			},
		),
		cities: cityEntries(game, players),
		economy: ownedEntries(
			// A wonder is listed under Wonders only.
			improvements.filter((i) => !(i.improvement in WONDER_CULTURE_PREREQ)),
			players,
			at("economy", everyImprovement.anchor),
			{
				playerId: (i) => i.owner_player_xml_id,
				nation: (i) => i.nation,
				id: (i) => i.improvement,
				label: improvementDisplayName,
				amount: (rows) => String(rows.length),
			},
		),
		specialists: ownedEntries(
			improvements.flatMap((i) =>
				i.specialist != null && specialistInfo(i.specialist) != null
					? [{ ...i, specialist: i.specialist }]
					: [],
			),
			players,
			at("specialists", tableAnchor("specialists")),
			{
				playerId: (i) => i.owner_player_xml_id,
				nation: (i) => i.nation,
				id: (i) => i.specialist,
				label: specialistName,
				amount: (rows) => String(rows.length),
			},
		),
	};
}

/** Everything a search looks through, by tab. */
export function findIndex(
	game: FullGameData,
	players: DetailPlayer[],
	charts: FindGroup[],
): FindGroup[] {
	const named = namedEntries(game, players);
	return charts.map((group) => ({
		...group,
		entries: [
			{
				key: group.id,
				label: group.label,
				detail: "",
				aliases: [],
				target: tabTop(group.id),
			},
			...group.entries,
			...(named[group.id] ?? []),
		],
	}));
}

/**
 * The entries whose own name, tab name or alias holds the typed text. The
 * detail isn't matched: "turn" is in nearly every one.
 */
export function searchGroups(index: FindGroup[], query: string): FindGroup[] {
	const term = query.trim().toLowerCase();
	const holds = (text: string): boolean => text.toLowerCase().includes(term);
	return index
		.map((group) => ({
			...group,
			entries: holds(group.label)
				? group.entries
				: group.entries.filter((e) => holds(e.label) || e.aliases.some(holds)),
		}))
		.filter((group) => group.entries.length > 0);
}
