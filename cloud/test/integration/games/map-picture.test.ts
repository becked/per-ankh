// GET /v1/games/:id/map.png — a picture of a game's whole map, drawn on the
// first request and stored.
//
// Integration only, for og-card.test.ts's reason: the rasterizer is a `.wasm`
// module that only workerd resolves. What this file checks is the wiring:
// the draw, the stored object and its stamp, the redraw on a stale stamp, the
// visibility rule, the cache posture, the canonical-URL rule, the budget, and
// that making a game private or deleting it takes the stored picture away.

import { applyD1Migrations, env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { nanoid } from "nanoid";
import { expectErrorCode, expectOk } from "../../helpers/assertions";
import { makeUser, type TestUser } from "../../helpers/builders";
import { makeBlob, putBlob, seedGame } from "../../helpers/games";
import { pollUntil } from "../../helpers/poll";
import { request } from "../../helpers/requests";
import {
	MAP_PICTURE_VERSION,
	mapPictureKey,
} from "../../../../src/lib/map-picture";

let owner: TestUser;

beforeAll(async () => {
	await applyD1Migrations(env.SHARE_DB, env.TEST_MIGRATIONS);
	owner = await makeUser({ discordUsername: "map-picture-owner" });
});

// A 6×6 temperate map with one Roman city and its territory, so the picture
// has terrain, a border and a marker to draw.
function mapTiles(): Record<string, unknown>[] {
	const tiles: Record<string, unknown>[] = [];
	for (let y = 0; y < 6; y++) {
		for (let x = 0; x < 6; x++) {
			const owned = x < 3 && y < 3;
			tiles.push({
				x,
				y,
				terrain: "TERRAIN_TEMPERATE",
				height: x === 5 ? "HEIGHT_HILL" : null,
				owner_nation: owned ? "NATION_ROME" : null,
				owner_city: owned ? "Roma" : null,
				is_city_center: x === 1 && y === 1,
			});
		}
	}
	return tiles;
}

async function seedMapGame(): Promise<string> {
	const gameId = await seedGame(owner, { isPublic: true });
	await putBlob(gameId, {
		...makeBlob("Map Fixture"),
		map_tiles: mapTiles(),
		city_statistics: {
			cities: [{ city_name: "Roma", first_owner_player_xml_id: 0 }],
		},
		player_nations: [{ player_xml_id: 0, nation: "NATION_ROME" }],
	});
	return gameId;
}

async function updatedAt(gameId: string): Promise<string> {
	const row = await env.SHARE_DB.prepare(
		`SELECT updated_at FROM games WHERE game_id = ?`,
	)
		.bind(gameId)
		.first<{ updated_at: string }>();
	if (!row) throw new Error(`no game ${gameId}`);
	return row.updated_at;
}

// Asked of the Worker rather than rebuilt here, as og-card.test.ts does.
async function canonicalPath(gameId: string): Promise<string> {
	const res = await SELF.fetch(`http://test/v1/games/${gameId}/map.png`, {
		redirect: "manual",
	});
	expect(res.status).toBe(302);
	const url = new URL(res.headers.get("Location")!);
	expect(url.searchParams.get("v")).toBe(await updatedAt(gameId));
	expect(url.searchParams.get("r")).toBe(String(MAP_PICTURE_VERSION));
	return `${url.pathname}${url.search}`;
}

function pngSize(bytes: Uint8Array): { width: number; height: number } {
	const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
	expect([...bytes.slice(0, 8)]).toEqual(signature);
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	return { width: view.getUint32(16), height: view.getUint32(20) };
}

async function countViews(): Promise<number> {
	const row = await env.SHARE_DB.prepare(
		`SELECT COUNT(*) AS n FROM events WHERE event_type = 'map_picture_view'`,
	).first<{ n: number }>();
	return row?.n ?? 0;
}

describe("GET /v1/games/:id/map.png", () => {
	it("draws the picture on the first request and stores it with its stamp", async () => {
		const gameId = await seedMapGame();
		expect(await env.SHARE_BUCKET.head(mapPictureKey(gameId))).toBeNull();

		const res = await request.get({ path: await canonicalPath(gameId) });
		expect(res.status).toBe(200);
		expect(res.headers.get("Content-Type")).toBe("image/png");
		const { width, height } = pngSize(new Uint8Array(await res.arrayBuffer()));
		expect(width).toBeGreaterThan(0);
		expect(height).toBeGreaterThan(0);

		const stored = await env.SHARE_BUCKET.head(mapPictureKey(gameId));
		expect(stored?.customMetadata).toEqual({
			v: await updatedAt(gameId),
			r: String(MAP_PICTURE_VERSION),
		});
	});

	it("serves the stored picture to a later request", async () => {
		const gameId = await seedMapGame();
		const path = await canonicalPath(gameId);
		await request.get({ path });
		const first = await env.SHARE_BUCKET.head(mapPictureKey(gameId));

		// The blob is gone, so a second draw would 404 BLOB_MISSING: a 200
		// here can only be the stored picture.
		await env.SHARE_BUCKET.delete(`games/${gameId}.json.gz`);
		const res = await request.get({ path });
		expect(res.status).toBe(200);
		await res.arrayBuffer();
		const second = await env.SHARE_BUCKET.head(mapPictureKey(gameId));
		expect(second?.etag).toBe(first?.etag);
	});

	it("draws again over a stored picture with another stamp", async () => {
		const gameId = await seedMapGame();
		await env.SHARE_BUCKET.put(mapPictureKey(gameId), new Uint8Array([1]), {
			customMetadata: { v: "2026-01-01 00:00:00", r: "0" },
		});

		const res = await request.get({ path: await canonicalPath(gameId) });
		expect(res.status).toBe(200);
		pngSize(new Uint8Array(await res.arrayBuffer()));
		const stored = await env.SHARE_BUCKET.head(mapPictureKey(gameId));
		expect(stored?.customMetadata?.v).toBe(await updatedAt(gameId));
		expect(stored?.size).toBeGreaterThan(1);
	});

	it("keeps its shared-cache directive through the wrapper", async () => {
		const gameId = await seedMapGame();
		const res = await request.get({ path: await canonicalPath(gameId) });
		expect(res.headers.get("Cache-Control")).toBe(
			"public, max-age=31536000, s-maxage=86400",
		);
		expect(res.headers.get("X-Request-Id")).toBeNull();
		await res.arrayBuffer();
	});

	it("redirects a superseded version pair, and a canonical pair with an extra parameter", async () => {
		const gameId = await seedMapGame();
		const canonical = await canonicalPath(gameId);
		const stale = await SELF.fetch(
			`http://test/v1/games/${gameId}/map.png?v=2026-01-01+00%3A00%3A00&r=${MAP_PICTURE_VERSION}`,
			{ redirect: "manual" },
		);
		expect(stale.status).toBe(302);
		expect(stale.headers.get("Location")).toBe(`http://test${canonical}`);
		expect(stale.headers.get("Cache-Control")).toBe(
			"public, max-age=3600, s-maxage=3600",
		);

		const extra = await SELF.fetch(`http://test${canonical}&x=1`, {
			redirect: "manual",
		});
		expect(extra.status).toBe(302);
		expect(extra.headers.get("Location")).toBe(`http://test${canonical}`);
	});

	it("404s a private game, for its owner as much as anyone, and an unknown one", async () => {
		const gameId = await seedGame(owner, { isPublic: false });
		await expectErrorCode(
			await request.get({ path: `/v1/games/${gameId}/map.png` }),
			{ status: 404, code: "NOT_FOUND" },
		);
		await expectErrorCode(
			await request.get({ path: `/v1/games/${gameId}/map.png`, as: owner }),
			{ status: 404, code: "NOT_FOUND" },
		);
		await expectErrorCode(
			await request.get({ path: `/v1/games/${nanoid(21)}/map.png` }),
			{ status: 404, code: "NOT_FOUND" },
		);
	});

	it("404s a game whose blob has no map tiles", async () => {
		const gameId = await seedGame(owner, { isPublic: true });
		await putBlob(gameId, {
			...makeBlob("Empty Map Fixture"),
			map_tiles: [],
			player_nations: [],
		});
		await expectErrorCode(
			await request.get({ path: await canonicalPath(gameId) }),
			{ status: 404, code: "NO_MAP" },
		);
	});

	it("charges the map_picture_view budget, before the lookup", async () => {
		const before = await countViews();
		await request.get({ path: `/v1/games/${nanoid(21)}/map.png` });
		// The insert is fire-and-forget, so it may land after the response.
		await pollUntil(async () => (await countViews()) > before);
		expect(await countViews()).toBe(before + 1);
	});

	it("deletes the stored picture when the game is made private", async () => {
		const gameId = await seedMapGame();
		const res = await request.get({ path: await canonicalPath(gameId) });
		await res.arrayBuffer();
		expect(await env.SHARE_BUCKET.head(mapPictureKey(gameId))).not.toBeNull();

		await expectOk(
			await request.patch({
				path: `/v1/games/${gameId}`,
				as: owner,
				body: { is_public: false },
			}),
		);
		expect(await env.SHARE_BUCKET.head(mapPictureKey(gameId))).toBeNull();
	});

	it("deletes the stored picture with the game", async () => {
		const gameId = await seedMapGame();
		const res = await request.get({ path: await canonicalPath(gameId) });
		await res.arrayBuffer();
		expect(await env.SHARE_BUCKET.head(mapPictureKey(gameId))).not.toBeNull();

		const del = await request.delete({
			path: `/v1/games/${gameId}`,
			as: owner,
		});
		expect(del.status).toBe(204);
		expect(await env.SHARE_BUCKET.head(mapPictureKey(gameId))).toBeNull();
	});
});
