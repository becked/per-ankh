// Old World's hex grid, shared by everything that has to ask "what is next to
// this tile?" or "where is this tile?", such as the map's border tracing and
// the Worker's map picture. The offset convention is parity-dependent, so a
// second hand-rolled copy would be silently wrong on half the rows.
//
// The Worker's map picture places its tiles by it, so a change to the grid
// bumps MAP_PICTURE_VERSION ($lib/map-picture).
//
// No `$lib` imports: the Worker imports this module.

// Hex geometry from atlas reference (pointy-top, matching sprite masks), in
// WORLD units. The atlas bakers hex-clip and cover-fit at build time, against
// the same two spacings in scripts/lib/atlas-bake.ts;
// `git grep -n 'lib/atlas-bake'` finds them. The dimensions also drive the
// political borders' edge segments.
//
// Aspect tracks the game's on-screen hex: pointy-top R = 5 world units
// (8.66 × 10) viewed at the camera's fixed 45° pitch → 8.66 × 7.07
// pixel-projected, aspect 1.225. Pinacotheca renders at the same tilt,
// so cell hex matches its image hex up to a uniform scale.
export const HEX_H_SPACING = 199;
export const HEX_V_SPACING = 122;
// Elliptical hex radii derived from grid spacing so polygons tessellate
// exactly: H_SPACING = 2 * apothem = R_X * sqrt(3); V_SPACING = 1.5 * R_Y.
export const HEX_RADIUS_X = HEX_H_SPACING / Math.sqrt(3);
export const HEX_RADIUS_Y = HEX_V_SPACING / 1.5;

/**
 * Convert hex grid coordinates to a world position.
 * Pointy-top orientation with even-r offset, Y-flipped for screen coords.
 */
export function hexToPixel(x: number, y: number): [number, number] {
	const px = x * HEX_H_SPACING + ((y + 1) % 2) * (HEX_H_SPACING / 2);
	// Negate Y so that game-north (high game Y) maps to low world Y. The map
	// view's OrthographicView (default flipY=true) and the map picture both
	// put low world Y at the top, matching the game's orientation.
	const py = -y * HEX_V_SPACING;
	return [px, py];
}

/**
 * Pointy-top elliptical hex polygon vertices centered at a world position,
 * closed (the first vertex repeats at the end).
 */
export function hexPolygon(cx: number, cy: number): [number, number][] {
	const vertices: [number, number][] = [];
	for (let i = 0; i < 6; i++) {
		// Pointy-top: first vertex at 90 degrees (top)
		const angle = (Math.PI / 3) * i - Math.PI / 2;
		vertices.push([
			cx + HEX_RADIUS_X * Math.cos(angle),
			cy + HEX_RADIUS_Y * Math.sin(angle),
		]);
	}
	vertices.push(vertices[0]);
	return vertices;
}

/**
 * The six tiles adjacent to (x, y), pointy-top even-r — the same offsets the
 * game uses (`Utils.DIRECTION_OFFSET_X_EVEN` / `_ODD` + `_Y`, indexed by
 * `DirectionType`). `hexToPixel` above shifts even rows right by half a
 * spacing, so even and odd rows have different diagonal neighbours.
 *
 * Returned in the order **[NE, E, SE, SW, W, NW]** to match `hexPolygon`'s
 * edge index — edge i connects vertex i to vertex i+1 and faces neighbour i.
 * Callers that only ask "is X beside me?" can ignore the order. Note
 * `hexToPixel` negates Y, so game y+1 renders as "north" (top of screen).
 *
 * Coordinates may fall outside the map; the game's `Game.tileGrid` bounds-
 * checks and returns nothing rather than wrapping, so a caller looking tiles
 * up by (x, y) gets the same answer by simply missing.
 */
export function hexNeighbors(x: number, y: number): [number, number][] {
	if (y % 2 === 0) {
		return [
			[x + 1, y + 1], // NE
			[x + 1, y], // E
			[x + 1, y - 1], // SE
			[x, y - 1], // SW
			[x - 1, y], // W
			[x, y + 1], // NW
		];
	}
	return [
		[x, y + 1], // NE
		[x + 1, y], // E
		[x, y - 1], // SE
		[x - 1, y - 1], // SW
		[x - 1, y], // W
		[x - 1, y + 1], // NW
	];
}

export type TileLookup<T> = (x: number, y: number) => T | undefined;

/**
 * Looks tiles up by (x, y), the coordinates `hexNeighbors` returns. A
 * coordinate off the map finds nothing.
 */
export function tileLookup<T extends { x: number; y: number }>(
	tiles: Iterable<T>,
): TileLookup<T> {
	const byCoord = new Map<string, T>();
	for (const t of tiles) byCoord.set(`${t.x},${t.y}`, t);
	return (x, y) => byCoord.get(`${x},${y}`);
}
