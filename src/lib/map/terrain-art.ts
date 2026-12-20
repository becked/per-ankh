// Which terrain art a tile gets: the rule every drawing of a map's terrain
// follows. `git grep -n 'map/terrain-art'` finds them. Each passes its own
// sprite set through `has`, such as the map view (SpriteMap), which passes the
// terrain-3d atlas manifest. The Worker's map picture draws by it too, so a
// change to which art a tile gets bumps MAP_PICTURE_VERSION ($lib/map-picture).
//
// No `$lib` imports: the Worker imports this module.

import type { CityInfo } from "../types/CityInfo";
import type { MapTile } from "../types/MapTile";
import type { PlayerNationEntry } from "../parser/types";

type TerrainTile = Pick<MapTile, "terrain" | "height">;
type OwnedTile = Pick<MapTile, "owner_city" | "owner_nation">;

// city_name → founding nation, the nation whose architecture the city renders
// in (see renderNationFor). Resolves each city's first_owner_player_xml_id
// through the player_nations sidecar. Empty when player_nations is absent,
// so callers fall back to owner_nation.
export function cityFounderNations(
	cities: readonly Pick<CityInfo, "city_name" | "first_owner_player_xml_id">[],
	playerNations: readonly PlayerNationEntry[],
): Map<string, string | null> {
	const map = new Map<string, string | null>();
	if (playerNations.length === 0) return map;
	const nationByPlayer = new Map<number, string | null>();
	for (const p of playerNations) {
		nationByPlayer.set(p.player_xml_id, p.nation);
	}
	for (const c of cities) {
		const founder =
			c.first_owner_player_xml_id != null
				? (nationByPlayer.get(c.first_owner_player_xml_id) ?? null)
				: null;
		map.set(c.city_name, founder);
	}
	return map;
}

// The nation whose architecture a tile renders in. The game styles a city by
// its FOUNDING nation regardless of later captures — and keeps that style
// even while the city is unowned mid-capture (owner_nation === null on every
// tile). So resolve the founder nation for the tile's city; fall back to the
// tile's current owner when the founder is unknown (pre-2.6.0 blob with no
// first_owner_player_xml_id, which leaves founderByCity empty).
export function renderNationFor(
	tile: OwnedTile,
	founderByCity: ReadonlyMap<string, string | null>,
): string | null {
	if (tile.owner_city) {
		const founder = founderByCity.get(tile.owner_city);
		if (founder) return founder;
	}
	return tile.owner_nation;
}

// Resolve a tile to its terrain-3d sprite keys. Two layers stack per tile: a
// FLAT base that fills the hex extent edge-to-edge, and (only on
// HILL/MOUNTAIN/VOLCANO) a relief sprite drawn on top.
//
// Why two layers: pinacotheca's HILL/MOUNTAIN/VOLCANO renders include
// spire/peak content that legitimately extends past the hex bbox (e.g.
// MOUNTAIN's groundHex is only 81% × 85% of source image). Cover-fit
// shrinks the hex base into the cell to fit the full image, leaving a
// visible canvas-color ring around relief tiles. Mirroring the URBAN /
// CATHEDRAL pattern, the matching FLAT sprite (which fills the hex
// edge-to-edge) is drawn underneath, then the relief on top — same trick
// that makes nation-owned urban tiles and tall improvements work.
//
// `urbanFamily` is the urban family of the tile's render nation
// (renderNationFor), or null when it has none.
//
// Resolution rules (apply to both base and relief):
//   FROST → TUNDRA   pinacotheca clarified that in-game frost tiles are
//                    literally TERRAIN_TUNDRA; TERRAIN_FROST is an orphan
//                    icon with no 3D backing.
//   WATER            HEIGHT_OCEAN/COAST/LAKE → TERRAIN_3D_WATER_*; no
//                    relief layer (water has no spire content).
//   URBAN, no nation TERRAIN_3D_URBAN_FLAT for the base; no relief
//                    (only URBAN_FLAT is rendered).
//   URBAN, owned     TERRAIN_3D_TEMPERATE_FLAT base + TEMPERATE_<height>
//                    relief — pinacotheca composes urban renders on a
//                    TERRAIN_TEMPERATE base, so a temperate underlay
//                    matches the source composition and gives the
//                    URBAN/CAPITAL overlay's hex-clip the right
//                    backstop.
//   Land biomes      TERRAIN_3D_<biome>_FLAT base + <biome>_<height>
//                    relief.
export function terrainBaseKey(
	tile: TerrainTile,
	urbanFamily: string | null,
	has: (key: string) => boolean,
): string | null {
	const t = tile.terrain;
	if (!t) return null;
	const biomePart =
		t === "TERRAIN_FROST" ? "TUNDRA" : t.replace(/^TERRAIN_/, "");
	if (biomePart === "WATER") {
		const heightPart = tile.height
			? tile.height.replace(/^HEIGHT_/, "")
			: "OCEAN";
		const key = `TERRAIN_3D_WATER_${heightPart}`;
		return has(key) ? key : null;
	}
	if (biomePart === "URBAN") {
		const key = urbanFamily
			? "TERRAIN_3D_TEMPERATE_FLAT"
			: "TERRAIN_3D_URBAN_FLAT";
		return has(key) ? key : null;
	}
	const key = `TERRAIN_3D_${biomePart}_FLAT`;
	return has(key) ? key : null;
}

export function terrainReliefKey(
	tile: TerrainTile,
	urbanFamily: string | null,
	has: (key: string) => boolean,
): string | null {
	const t = tile.terrain;
	if (!t) return null;
	const heightPart = tile.height ? tile.height.replace(/^HEIGHT_/, "") : "FLAT";
	if (
		heightPart !== "HILL" &&
		heightPart !== "MOUNTAIN" &&
		heightPart !== "VOLCANO"
	) {
		return null;
	}
	const biomePart =
		t === "TERRAIN_FROST" ? "TUNDRA" : t.replace(/^TERRAIN_/, "");
	if (biomePart === "WATER") return null;
	if (biomePart === "URBAN") {
		if (!urbanFamily) return null;
		const key = `TERRAIN_3D_TEMPERATE_${heightPart}`;
		return has(key) ? key : null;
	}
	const key = `TERRAIN_3D_${biomePart}_${heightPart}`;
	return has(key) ? key : null;
}
