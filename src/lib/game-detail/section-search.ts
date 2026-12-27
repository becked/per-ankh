// What the long page's Search finds: its sections and headings, and the named
// things in the game's tables. A result opens the section or heading that
// holds the thing, not its row.
import type { FullGameData } from "$lib/parser/types";
import {
	cityName,
	formatEnum,
	turnLabel,
	unitName,
} from "$lib/utils/formatting";
import { gameTabLabel, type GameTabId } from "./game-tabs.svelte";
import {
	classifyUnit,
	cityOwner,
	improvementDisplayName,
	lawAdoptions,
	ownedByPlayer,
	techName,
	type DetailPlayer,
} from "./helpers";
import { tabBlocks, type GameSection, type SectionTarget } from "./tab-blocks";

export type SearchEntry = {
	key: string;
	/** The heading the entry is grouped under. */
	kind: string;
	label: string;
	/** Who has it and when or how many, such as "Greece Turn 55". */
	detail: string;
	target: SectionTarget;
};

export type SearchGroup = { kind: string; entries: SearchEntry[] };

const sectionTop = (tab: GameTabId): SectionTarget => ({
	tab,
	anchor: null,
	view: null,
});

/**
 * One entry per distinct thing, listing each player who has it in player
 * order: "Greece Turn 19, Hatti Turn 40".
 */
function ownedEntries<T extends { player_id: number; nation: string | null }>(
	rows: T[],
	players: DetailPlayer[],
	kind: string,
	target: SectionTarget,
	idOf: (row: T) => string,
	labelOf: (id: string) => string,
	amountOf: (row: T) => string,
): SearchEntry[] {
	const details = new Map<string, string[]>();
	for (const player of players) {
		for (const row of ownedByPlayer(
			rows,
			player,
			(r) => r.player_id,
			(r) => r.nation,
		)) {
			const id = idOf(row);
			const parts = details.get(id) ?? [];
			parts.push(`${player.label} ${amountOf(row)}`);
			details.set(id, parts);
		}
	}
	return [...details]
		.map(([id, parts]) => ({
			key: `${kind}:${id}`,
			kind,
			label: labelOf(id),
			detail: parts.join(", "),
			target,
		}))
		.sort((a, b) => a.label.localeCompare(b.label));
}

export function searchEntries(
	game: FullGameData,
	players: DetailPlayer[],
	sections: GameSection[],
): SearchEntry[] {
	const { byTurn: lawsByTurn } = tabBlocks("laws", game, players);
	const { byTurn } = tabBlocks("techs", game, players);
	const { built } = tabBlocks("military", game, players);
	const { civilian } = tabBlocks("economy", game, players);
	const cities = game.city_statistics.cities.map((city): SearchEntry => {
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
			key: `city:${city.city_id}`,
			kind: gameTabLabel("cities"),
			label: cityName(city.city_name),
			detail: `${holder} ${turnLabel(city.founded_turn)}`,
			target: sectionTop("cities"),
		};
	});

	return [
		...sections.map((s) => ({
			key: `section:${s.id}`,
			kind: "Sections",
			label: s.label,
			detail: "",
			target: sectionTop(s.id),
		})),
		...sections.flatMap((s) =>
			s.headings.map((h) => ({
				key: h.key,
				kind: s.label,
				label: h.title,
				detail: "",
				target: h,
			})),
		),
		...ownedEntries(
			game.player_wonders,
			players,
			gameTabLabel("wonders"),
			sectionTop("wonders"),
			(w) => w.wonder,
			improvementDisplayName,
			(w) => turnLabel(w.completed_turn),
		),
		...ownedEntries(
			game.completed_techs,
			players,
			byTurn.title,
			{ tab: "techs", anchor: byTurn.anchor, view: null },
			(t) => t.tech,
			techName,
			(t) => turnLabel(t.completed_turn),
		),
		...ownedEntries(
			lawAdoptions(game.law_adoption_history),
			players,
			lawsByTurn.title,
			{ tab: "laws", anchor: lawsByTurn.anchor, view: null },
			(l) => l.law,
			(law) => formatEnum(law, "LAW_"),
			(l) => turnLabel(l.adopted_turn),
		),
		...ownedEntries(
			game.units_produced.filter((u) => classifyUnit(u.unit_type) !== null),
			players,
			built.title,
			{ tab: "military", anchor: built.anchor, view: null },
			(u) => u.unit_type,
			unitName,
			(u) => String(u.count),
		),
		...ownedEntries(
			game.units_produced.filter((u) => classifyUnit(u.unit_type) === null),
			players,
			civilian.title,
			{ tab: "economy", anchor: civilian.anchor, view: null },
			(u) => u.unit_type,
			unitName,
			(u) => String(u.count),
		),
		...cities.sort((a, b) => a.label.localeCompare(b.label)),
	];
}

/** The entries holding the typed text, grouped by kind in index order. */
export function searchGroups(
	entries: SearchEntry[],
	query: string,
): SearchGroup[] {
	const term = query.trim().toLowerCase();
	const groups = new Map<string, SearchEntry[]>();
	for (const entry of entries) {
		const text = `${entry.label} ${entry.detail} ${entry.kind}`.toLowerCase();
		if (!text.includes(term)) continue;
		const group = groups.get(entry.kind);
		if (group) group.push(entry);
		else groups.set(entry.kind, [entry]);
	}
	return [...groups].map(([kind, found]) => ({ kind, entries: found }));
}
