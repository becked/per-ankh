// The map picture's SVG builder. Pure, like og-card/card-svg.ts, so the crop,
// the choice of art size and what gets drawn are pinned here. The rasterizer
// and the stored picture are tested in
// cloud/test/integration/games/map-picture.test.ts.

import { describe, expect, it } from "vitest";
import { buildMapPictureSvg } from "./picture-svg";
import { MAP_PICTURE_ART_SIZES } from "../generated/map-picture-art";
import { getCivilizationColor } from "../../../src/lib/config/nations";
import type { MapTile } from "../../../src/lib/types/MapTile";

function tile(over: Partial<MapTile> & { x: number; y: number }): MapTile {
	return {
		terrain: "TERRAIN_TEMPERATE",
		height: null,
		vegetation: null,
		resource: null,
		improvement: null,
		improvement_pillaged: false,
		has_road: false,
		specialist: null,
		tribe_site: null,
		river_w: false,
		river_sw: false,
		river_se: false,
		owner_nation: null,
		owner_city: null,
		is_city_center: false,
		is_capital: false,
		...over,
	};
}

// A width × height map of temperate tiles; `over` adds to each tile.
function grid(
	width: number,
	height: number,
	over: (x: number, y: number) => Partial<MapTile> = () => ({}),
): MapTile[] {
	const tiles: MapTile[] = [];
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			tiles.push(tile({ x, y, ...over(x, y) }));
		}
	}
	return tiles;
}

// A 6×6 map with one Roman city, its territory, and a column of hills.
function romanMap(): MapTile[] {
	return grid(6, 6, (x, y) => {
		const owned = x < 3 && y < 3;
		return {
			height: x === 5 ? "HEIGHT_HILL" : null,
			owner_nation: owned ? "NATION_ROME" : null,
			owner_city: owned ? "Roma" : null,
			is_city_center: x === 1 && y === 1,
		};
	});
}

function draw(tiles: MapTile[]) {
	const picture = buildMapPictureSvg(tiles);
	if (!picture) throw new Error("no picture");
	return picture;
}

const count = (svg: string, pattern: RegExp) =>
	(svg.match(pattern) ?? []).length;

describe("buildMapPictureSvg", () => {
	it("returns null for a game with no map tiles", () => {
		expect(buildMapPictureSvg([])).toBeNull();
	});

	// Across, the covered part runs between the outermost tile centres:
	// 5 × 199 + 199 / 2 = 1094.5 world units. Down, it runs from the top
	// row's upper vertices to the bottom row's lower ones: 5 × 122 + 81.3.
	// A map this small wants a hex wider than any cut, so it gets the widest,
	// 45 px, and one pixel comes off each side.
	it("crops a small map inside its hexes' outer edge at the widest cut", () => {
		const { svg, width, height } = draw(romanMap());
		expect(width).toBe(Math.floor((1094.5 * 45) / 199) - 2);
		expect(height).toBe(Math.floor(((5 * 122 + 122 / 1.5) * 45) / 199) - 2);
		expect(svg).toContain(`viewBox="0 0 ${width} ${height}"`);
	});

	// An 80-wide map spans 79 × 199 + 199 / 2 world units. A 1600 px picture
	// wants a hex 20.1 px wide, so the 20 px cut is the nearest.
	it("picks the cut that puts a wide map nearest the target width", () => {
		const { width } = draw(grid(80, 2));
		expect(width).toBe(Math.floor(((79 * 199 + 99.5) * 20) / 199) - 2);
	});

	it("draws a base on every tile and a relief over each hill, reliefs last", () => {
		const { svg } = draw(romanMap());
		const uses = svg.match(/<use href="#t\d+"/g) ?? [];
		expect(uses).toHaveLength(36 + 6);
		const hillId = uses[uses.length - 1];
		expect(uses.slice(0, 36)).not.toContain(hillId);
		expect(uses.slice(36).every((u) => u === hillId)).toBe(true);
	});

	// A nation's urban tile and an unowned one draw the same cell, the plain
	// urban one, since the picture has no city art to lay over a temperate cell.
	it("draws every urban tile with the plain urban cell", () => {
		const { svg } = draw(
			romanMap().map((t) =>
				(t.x === 1 && t.y === 1) || (t.x === 4 && t.y === 4)
					? { ...t, terrain: "TERRAIN_URBAN" }
					: t,
			),
		);
		const urbanArt = MAP_PICTURE_ART_SIZES.find((s) => s.hexWidth === 45)
			?.sprites.TERRAIN_3D_URBAN_FLAT;
		const urbanId = [
			...svg.matchAll(/<image id="(t\d+)"[^>]*base64,([^"]+)"/g),
		].find(([, , art]) => art === urbanArt)?.[1];
		expect(urbanId).toBeDefined();
		expect(count(svg, new RegExp(`<use href="#${urbanId}"`, "g"))).toBe(2);
	});

	it("draws the border in the owner's colour and one marker on the city", () => {
		const { svg } = draw(romanMap());
		const rome = getCivilizationColor("NATION_ROME");
		const paths = count(svg, /<path /g);
		expect(paths).toBeGreaterThan(0);
		expect(count(svg, new RegExp(`<path [^>]*stroke="${rome}"`, "g"))).toBe(
			paths,
		);
		expect(count(svg, /<circle /g)).toBe(1);
		expect(svg).toMatch(new RegExp(`<circle [^>]*fill="${rome}"`));
	});

	// Roma sits at (1, 1), world (199, −122). The crop starts at the leftmost
	// tile centre, x 0, and half a hex radius above the top row, y −650.7, and
	// the inset moves everything a pixel up and left. At 45 / 199:
	// 199 × 45 / 199 − 1 = 44.0, and 528.7 × 45 / 199 − 1 = 118.5.
	it("places what it draws inside the crop", () => {
		const { svg } = draw(romanMap());
		expect(svg).toContain(`<circle cx="44.0" cy="118.5"`);
	});
});
