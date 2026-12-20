// A game's whole map at its final turn, as SVG: painted terrain, territory
// borders in each nation's colour, and a marker on each city. Rasterized by
// the link-preview card's resvg (../og-card/raster.ts) and stored, so it is
// drawn once per game and renderer version (handler.ts).
//
// Drawn from the blob's map_tiles, which are the final turn, by the rules the
// map view draws by: the terrain art from $lib/map/terrain-art and the
// borders from $lib/map/territory-outline, both in the map view's world
// coordinates ($lib/utils/hex), scaled here to picture pixels.
//
// The picture is cropped inside the hexes' ragged outer edge, so the map
// reaches all four sides.

import {
	getCivilizationColor,
	UNOWNED_CITY_BORDER_COLOR,
} from "../../../src/lib/config/nations";
import {
	cityFounderNations,
	renderNationFor,
	terrainBaseKey,
	terrainReliefKey,
} from "../../../src/lib/map/terrain-art";
import {
	buildTerritoryOutline,
	tileVertexMap,
	type Point,
} from "../../../src/lib/map/territory-outline";
import type { PlayerNationEntry } from "../../../src/lib/parser/types";
import type { CityInfo } from "../../../src/lib/types/CityInfo";
import type { MapTile } from "../../../src/lib/types/MapTile";
import {
	HEX_H_SPACING,
	HEX_RADIUS_Y,
	hexToPixel,
	tileLookup,
} from "../../../src/lib/utils/hex";
import {
	MAP_PICTURE_ART_SIZES,
	MAP_PICTURE_URBAN_FAMILIES,
	type MapPictureArtSize,
} from "../generated/map-picture-art";

// The width the picture is drawn at, before the art's hex widths round it.
// The page crops the picture to its own box, so this is the widest box it is
// drawn sharp for.
const MAP_PICTURE_TARGET_WIDTH = 1600;

// Pixels cropped from each side inside the covered part of the map. The art
// sits on whole pixels, so its edge can fall short of the computed line.
const EDGE_INSET = 1;

// Border and marker sizes as shares of the hex width, so a map of any size
// reads the same at its own scale.
const BORDER_WIDTH = 0.09;
const MARKER_RADIUS = 0.2;
const MARKER_OUTLINE = 0.05;

interface MapPictureInput {
	tiles: readonly MapTile[];
	cities: readonly Pick<CityInfo, "city_name" | "first_owner_player_xml_id">[];
	playerNations: readonly PlayerNationEntry[];
}

interface MapPictureSvg {
	svg: string;
	width: number;
	height: number;
}

// The cut whose hex width puts the picture nearest the target width, on a
// ratio rather than a difference so a narrow and a wide map miss it by the
// same share.
function artSizeFor(idealHexWidth: number): MapPictureArtSize {
	let best = MAP_PICTURE_ART_SIZES[0];
	for (const size of MAP_PICTURE_ART_SIZES) {
		const miss = Math.abs(Math.log(size.hexWidth / idealHexWidth));
		if (miss < Math.abs(Math.log(best.hexWidth / idealHexWidth))) {
			best = size;
		}
	}
	return best;
}

function pathData(points: Point[], toPicture: (p: Point) => Point): string {
	return (
		points
			.map((p, i) => {
				const [x, y] = toPicture(p);
				return `${i === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`;
			})
			.join("") + "Z"
	);
}

// Null for a game with no map tiles.
export function buildMapPictureSvg(
	input: MapPictureInput,
): MapPictureSvg | null {
	const { tiles } = input;
	if (tiles.length === 0) return null;

	let minX = Infinity;
	let maxX = -Infinity;
	let minY = Infinity;
	let maxY = -Infinity;
	for (const t of tiles) {
		const [px, py] = hexToPixel(t.x, t.y);
		minX = Math.min(minX, px);
		maxX = Math.max(maxX, px);
		minY = Math.min(minY, py);
		maxY = Math.max(maxY, py);
	}
	// The picture keeps only the part of the map that every row of hexes
	// covers. Alternate rows sit half a hex apart, so every other row stops
	// half a hex short at each side, and the top and bottom rows end in
	// points. Across, the covered part runs between the outermost tile
	// centres, which is where the short rows' sides fall. Down, it runs from
	// the top row's upper vertices to the bottom row's lower ones.
	const left = minX;
	const top = minY - HEX_RADIUS_Y / 2;
	const spanX = maxX - minX;
	const spanY = maxY - minY + HEX_RADIUS_Y;
	const size = artSizeFor((MAP_PICTURE_TARGET_WIDTH * HEX_H_SPACING) / spanX);
	const scale = size.hexWidth / HEX_H_SPACING;
	const width = Math.floor(spanX * scale) - 2 * EDGE_INSET;
	const height = Math.floor(spanY * scale) - 2 * EDGE_INSET;
	const toPicture = ([wx, wy]: Point): Point => [
		(wx - left) * scale - EDGE_INSET,
		(wy - top) * scale - EDGE_INSET,
	];

	// Terrain. Every base under every relief, as the map view's two layers
	// stack. Each cut is drawn at its own size on whole pixels, which is what
	// lets resvg copy it rather than resample it.
	const founders = cityFounderNations(input.cities, input.playerNations);
	const has = (key: string) => key in size.sprites;
	const ids = new Map<string, string>();
	const idFor = (key: string): string => {
		let id = ids.get(key);
		if (!id) {
			id = `t${ids.size}`;
			ids.set(key, id);
		}
		return id;
	};
	const bases: string[] = [];
	const reliefs: string[] = [];
	for (const tile of tiles) {
		const nation = renderNationFor(tile, founders);
		const family = nation ? (MAP_PICTURE_URBAN_FAMILIES[nation] ?? null) : null;
		const [cx, cy] = toPicture(hexToPixel(tile.x, tile.y));
		const x = Math.round(cx - size.cellWidth / 2);
		const y = Math.round(cy - size.cellHeight / 2);
		const base = terrainBaseKey(tile, family, has);
		if (base) bases.push(`<use href="#${idFor(base)}" x="${x}" y="${y}"/>`);
		const relief = terrainReliefKey(tile, family, has);
		if (relief) {
			reliefs.push(`<use href="#${idFor(relief)}" x="${x}" y="${y}"/>`);
		}
	}
	const defs = [...ids]
		.map(
			([key, id]) =>
				`<image id="${id}" width="${size.cellWidth}" height="${size.cellHeight}" href="data:image/png;base64,${size.sprites[key]}"/>`,
		)
		.join("");

	// Nation borders, keyed on the tile's owner as the map view's are.
	const strokeWidth = (size.hexWidth * BORDER_WIDTH).toFixed(2);
	const borders = buildTerritoryOutline({
		tiles,
		tileAt: tileLookup(tiles),
		vertexMap: tileVertexMap(tiles),
		keyOf: (t) =>
			t.owner_nation && getCivilizationColor(t.owner_nation)
				? t.owner_nation
				: null,
	})
		.map(
			({ key, path }) =>
				`<path d="${pathData(path, toPicture)}" fill="none" stroke="${getCivilizationColor(key)}" stroke-width="${strokeWidth}" stroke-linejoin="round"/>`,
		)
		.join("");

	// A marker on each city: its holder's colour, or for a city no player
	// holds the one colour the map view outlines such a city in.
	const radius = (size.hexWidth * MARKER_RADIUS).toFixed(2);
	const outline = (size.hexWidth * MARKER_OUTLINE).toFixed(2);
	const markers = tiles
		.filter((t) => t.is_city_center)
		.map((t) => {
			const [cx, cy] = toPicture(hexToPixel(t.x, t.y));
			const fill =
				(t.owner_nation ? getCivilizationColor(t.owner_nation) : undefined) ??
				UNOWNED_CITY_BORDER_COLOR;
			return `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${radius}" fill="${fill}" stroke="black" stroke-opacity="0.7" stroke-width="${outline}"/>`;
		})
		.join("");

	const svg =
		`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
		`<defs>${defs}</defs>${bases.join("")}${reliefs.join("")}${borders}${markers}</svg>`;
	return { svg, width, height };
}
