// The territory-border edge rule: which hex edges outline a group of tiles,
// and how those edges become one smooth closed path per island. Everything
// that draws a nation's border reads it, such as the map view (SpriteMap), so
// each draws the border in the same place.
// `git grep -n 'map/territory-outline'` finds them.
//
// Coordinates are world units (hexToPixel, $lib/utils/hex). A caller that
// draws at another scale maps the returned points itself.
//
// The Worker's map picture draws by it too, so a change to where a border
// runs bumps MAP_PICTURE_VERSION ($lib/map-picture).
//
// No `$lib` imports: the Worker imports this module.

import {
	hexNeighbors,
	hexPolygon,
	hexToPixel,
	type TileLookup,
} from "../utils/hex";

// Borders are inset slightly into the territory so adjacent groups' borders
// are clearly distinct, but kept close to the actual edge to match the
// in-game look. Per-vertex inset uses the centroid of same-group tiles meeting
// at that vertex, so adjacent same-group tiles' segments share endpoints and
// chain into closed paths around each territory island. The chained paths are
// then smoothed via Chaikin corner-cutting so the rendered borders read as
// continuous curves rather than crystalline hex-vertex polygons.
const BORDER_INSET = 0.1;
export const BORDER_SMOOTH_ITERATIONS = 3;

export type Point = [number, number];

// Stable key for a hex vertex. Hex tessellation is exact, so the same
// physical vertex computed from neighboring tiles produces identical (or
// FP-equivalent) coordinates; rounding to 2 decimals collapses any drift.
export function vertexKey(v: Point): string {
	return `${Math.round(v[0] * 100)},${Math.round(v[1] * 100)}`;
}

// Chaikin's corner-cutting algorithm. Each iteration replaces every vertex
// with two new points at 1/4 and 3/4 along the adjacent edges. Converges to
// a smooth quadratic B-spline curve and never overshoots, which avoids the
// bulging that uniform Catmull-Rom can produce at sharp 60° peninsulas.
// Operates on closed paths (no repeated start vertex).
export function chaikinSmoothClosed(pts: Point[], iterations: number): Point[] {
	let current = pts;
	for (let iter = 0; iter < iterations; iter++) {
		const m = current.length;
		const next: Point[] = new Array(m * 2);
		for (let i = 0; i < m; i++) {
			const p1 = current[i];
			const p2 = current[(i + 1) % m];
			next[i * 2] = [0.75 * p1[0] + 0.25 * p2[0], 0.75 * p1[1] + 0.25 * p2[1]];
			next[i * 2 + 1] = [
				0.25 * p1[0] + 0.75 * p2[0],
				0.25 * p1[1] + 0.75 * p2[1],
			];
		}
		current = next;
	}
	return current;
}

// Per-vertex list of the tiles meeting there, so adjacent same-group tiles
// converge on the same inset position at shared corners. Built once per tile
// set and passed to every buildTerritoryOutline call over it.
export function tileVertexMap<T extends { x: number; y: number }>(
	tiles: readonly T[],
): Map<string, T[]> {
	const vertexMap = new Map<string, T[]>();
	for (const tile of tiles) {
		const [cx, cy] = hexToPixel(tile.x, tile.y);
		const verts = hexPolygon(cx, cy);
		for (let i = 0; i < 6; i++) {
			const k = vertexKey(verts[i]);
			const list = vertexMap.get(k);
			if (list) list.push(tile);
			else vertexMap.set(k, [tile]);
		}
	}
	return vertexMap;
}

export interface TerritoryOutline {
	key: string;
	// Closed: the first point repeats at the end.
	path: Point[];
}

// Inset, smoothed territory outlines for tiles grouped by `keyOf`. A tile
// joins the group `keyOf(tile)`, or is skipped when that returns null. Each
// group's outer boundary is inset toward the group's centroid at every vertex
// — so adjacent same-group tiles share inset corners and their boundary edges
// chain into closed loops — then Chaikin-smoothed. One outline per island.
export function buildTerritoryOutline<
	T extends { x: number; y: number },
>(opts: {
	tiles: readonly T[];
	tileAt: TileLookup<T>;
	vertexMap: Map<string, T[]>;
	keyOf: (tile: T) => string | null;
}): TerritoryOutline[] {
	const { tiles, tileAt, vertexMap, keyOf } = opts;

	interface BoundaryEdge {
		source: Point;
		target: Point;
		sourceKey: string;
		targetKey: string;
	}

	const edgesByGroup = new Map<string, BoundaryEdge[]>();
	for (const tile of tiles) {
		const key = keyOf(tile);
		if (key == null) continue;

		const [cx, cy] = hexToPixel(tile.x, tile.y);
		const verts = hexPolygon(cx, cy);
		const neighbors = hexNeighbors(tile.x, tile.y);

		// Inset each of this tile's 6 vertices toward the centroid of
		// same-group tiles meeting there, so adjacent tiles converge on the
		// same inset position at shared corners and chain cleanly.
		const insetPos: Point[] = [];
		for (let i = 0; i < 6; i++) {
			const v = verts[i];
			const meetingTiles = vertexMap.get(vertexKey(v)) ?? [tile];
			let sumX = 0;
			let sumY = 0;
			let count = 0;
			for (const t of meetingTiles) {
				if (keyOf(t) !== key) continue;
				const [tcx, tcy] = hexToPixel(t.x, t.y);
				sumX += tcx;
				sumY += tcy;
				count++;
			}
			if (count === 0) {
				sumX = cx;
				sumY = cy;
				count = 1;
			}
			const cenX = sumX / count;
			const cenY = sumY / count;
			insetPos.push([
				v[0] + (cenX - v[0]) * BORDER_INSET,
				v[1] + (cenY - v[1]) * BORDER_INSET,
			]);
		}

		for (let i = 0; i < 6; i++) {
			const [nx, ny] = neighbors[i];
			const neighbor = tileAt(nx, ny);
			if (neighbor && keyOf(neighbor) === key) continue;
			const src = insetPos[i];
			const dst = insetPos[(i + 1) % 6];
			const edge: BoundaryEdge = {
				source: src,
				target: dst,
				sourceKey: vertexKey(src),
				targetKey: vertexKey(dst),
			};
			const list = edgesByGroup.get(key);
			if (list) list.push(edge);
			else edgesByGroup.set(key, [edge]);
		}
	}

	// Chain each group's boundary edges into closed paths (one per island).
	// Walks the directed-edge graph; each boundary vertex has exactly one
	// in-edge and one out-edge per island, so the chain is unambiguous.
	const out: TerritoryOutline[] = [];
	for (const [key, edges] of edgesByGroup) {
		const adjacency = new Map<string, BoundaryEdge[]>();
		for (const e of edges) {
			const list = adjacency.get(e.sourceKey);
			if (list) list.push(e);
			else adjacency.set(e.sourceKey, [e]);
		}

		const visited = new Set<BoundaryEdge>();
		for (const startEdge of edges) {
			if (visited.has(startEdge)) continue;
			const chain: Point[] = [startEdge.source];
			let current: BoundaryEdge | undefined = startEdge;
			while (current && !visited.has(current)) {
				visited.add(current);
				const candidates = adjacency.get(current.targetKey);
				const nextEdge = candidates?.find((e) => !visited.has(e));
				if (nextEdge) chain.push(current.target);
				current = nextEdge;
			}
			const smoothed =
				chain.length >= 4
					? chaikinSmoothClosed(chain, BORDER_SMOOTH_ITERATIONS)
					: chain;
			out.push({ key, path: [...smoothed, smoothed[0]] });
		}
	}
	return out;
}
