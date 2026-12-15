// Pure shaping for the Religion tab: a religion's theologies by tier, and the
// cities and families that hold it grouped by owner. Relative imports only, so
// the Worker's test runner can load it (cloud/src/religion.test.ts).

import { THEOLOGY_TIER } from "../generated/theology-tiers";
import type { CityInfo } from "../types/CityInfo";
import type { GameReligion } from "../types/GameReligion";

/** One theology on a religion card. */
export interface TheologyRow {
	/** THEOLOGY_* zType. */
	theology: string;
	/** 1-based, as players say it. Null for a theology the bake doesn't know. */
	tier: number | null;
	/** Null on a blob parsed before the theology history existed. */
	turn: number | null;
	playerId: number | null;
	/** Established, then replaced by a later theology of the same tier. */
	replaced: boolean;
}

/**
 * A religion's theologies, by tier and then by the turn they were established.
 *
 * The history lists every theology the religion established, a replaced one
 * included. An entry is replaced when the religion established another
 * theology of the same tier after it: a religion holds one theology per tier
 * (`Game.canEstablishTheology`, Game.cs:13767, accepts a theology only when
 * the religion's theology count equals its tier), and the `mbChangeTheology`
 * branch of `Player.doBonus` (PlayerBonus.cs:6675) swaps it. A blob without
 * the history falls back to the current list, with no turn or player.
 */
export function theologyRows(religion: GameReligion): TheologyRow[] {
	const tierOf = (t: string): number | null => THEOLOGY_TIER[t] ?? null;
	const history = religion.theology_history;
	const rows: TheologyRow[] =
		history != null
			? history.map((entry, i) => {
					const tier = tierOf(entry.theology);
					return {
						theology: entry.theology,
						tier,
						turn: entry.turn,
						playerId: entry.player_xml_id,
						// An unknown tier matches nothing: two theologies the bake
						// doesn't know are not known to share a tier.
						replaced:
							tier != null &&
							history
								.slice(i + 1)
								.some((later) => tierOf(later.theology) === tier),
					};
				})
			: (religion.theologies ?? []).map((theology) => ({
					theology,
					tier: tierOf(theology),
					turn: null,
					playerId: null,
					replaced: false,
				}));
	return rows.sort(
		(a, b) =>
			(a.tier ?? Infinity) - (b.tier ?? Infinity) ||
			(a.turn ?? 0) - (b.turn ?? 0),
	);
}

// A player's place in `playerOrder`; anyone not in it sorts last.
function playerRank(
	playerOrder: readonly number[],
	playerId: number | null,
): number {
	const i = playerId != null ? playerOrder.indexOf(playerId) : -1;
	return i >= 0 ? i : playerOrder.length;
}

/** The cities one owner holds that have a religion. */
export interface ReligionCityGroup {
	/** The owning player's xml id; null for a city no player holds. */
	playerId: number | null;
	/** The owning nation or tribe, for a city whose owner has no player id. */
	nation: string | null;
	tribe: string | null;
	cities: CityInfo[];
}

/**
 * The cities a religion is present in at the save's last turn, grouped by
 * owner: the players in the order given, then cities no player holds. A city's
 * religions are the save's `<City><Religion>` presence list, so this is where
 * the religion ended up, not when it got there.
 */
export function religionCityGroups(
	religion: string,
	cities: readonly CityInfo[],
	playerOrder: readonly number[],
): ReligionCityGroup[] {
	const groups = new Map<string, ReligionCityGroup>();
	for (const city of cities) {
		if (!(city.religions ?? []).includes(religion)) continue;
		const playerId = city.owner_player_xml_id ?? null;
		const tribe = city.tribe ?? null;
		const key =
			playerId != null
				? `p${playerId}`
				: `c${tribe ?? city.owner_nation ?? ""}`;
		const group = groups.get(key) ?? {
			playerId,
			nation: city.owner_nation,
			tribe,
			cities: [],
		};
		group.cities.push(city);
		groups.set(key, group);
	}
	const out = [...groups.values()].sort(
		(a, b) =>
			playerRank(playerOrder, a.playerId) - playerRank(playerOrder, b.playerId),
	);
	for (const g of out) {
		g.cities.sort((a, b) => a.founded_turn - b.founded_turn);
	}
	return out;
}

/** The families one player holds that follow a religion. */
export interface ReligionFamilyGroup<F> {
	playerId: number;
	families: F[];
}

/**
 * The families that follow a religion, grouped by the player that holds them,
 * in the order given. Families keep the order they come in within a group.
 */
export function religionFamilyGroups<
	F extends { religion?: string | null; player_xml_id: number },
>(
	religion: string,
	families: readonly F[],
	playerOrder: readonly number[],
): ReligionFamilyGroup<F>[] {
	const groups = new Map<number, ReligionFamilyGroup<F>>();
	for (const family of families) {
		if (family.religion !== religion) continue;
		const group = groups.get(family.player_xml_id) ?? {
			playerId: family.player_xml_id,
			families: [],
		};
		group.families.push(family);
		groups.set(family.player_xml_id, group);
	}
	return [...groups.values()].sort(
		(a, b) =>
			playerRank(playerOrder, a.playerId) - playerRank(playerOrder, b.playerId),
	);
}
