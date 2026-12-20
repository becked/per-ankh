// GET /v1/games/:id/map.png — a picture of one public game's whole map at its
// final turn (picture-svg.ts).
//
// Drawn on the first request for it and stored (storage.ts); every later
// request is served the stored picture. No game needs a sweep or an action
// from its owner. The URL carries `?v=<updated_at>&r=<MAP_PICTURE_VERSION>`
// ($lib/map-picture), as card.png's does, so a picture at that pair never
// changes and the TTL below can be long. A stored picture whose stamp is not
// the current pair is drawn again and replaced.
//
// The page shows it through a Cloudflare Images transformation on the site's
// own host, which reads this URL as its source, so most views never reach
// this Worker.

import {
	MAP_PICTURE_VERSION,
	mapPictureKey,
} from "../../../src/lib/map-picture";
import type { PlayerNationEntry } from "../../../src/lib/parser/types";
import type { CityInfo } from "../../../src/lib/types/CityInfo";
import type { MapTile } from "../../../src/lib/types/MapTile";
import { readBlob } from "../blob-cache";
import { MAX_BLOB_DECOMPRESSED, type GamesEnv } from "../games";
import { beginR2Op, logError } from "../log";
import { renderPng } from "../og-card/raster";
import {
	ceilingFrom,
	enforceReadRateLimit,
	type ReadBudget,
} from "../read-budget";
import type { FullGameData } from "../schemas/game";
import { cloudCorsHeaders, decompressWithLimit, errorResponse } from "../util";
import { buildMapPictureSvg } from "./picture-svg";
import { currentStamp } from "./storage";

// Its own budget, as the link-preview card has, rather than a share of
// `anon_read`: the picture is an image a page embeds, so a page with it in
// view would otherwise spend the reader's game-page budget on decoration.
// Set as high as the card's for the same reason: one picture is one request,
// it is behind a long shared-cache TTL and the transformation's own cache,
// and when the budget does fire the page loses a backdrop rather than
// failing.
//
// The default only — read the effective ceiling with mapPictureViewPerHour().
const MAP_PICTURE_VIEW_PER_HOUR = 600;

function mapPictureViewPerHour(env: GamesEnv): number {
	return ceilingFrom(
		env.MAP_PICTURE_VIEW_PER_HOUR,
		MAP_PICTURE_VIEW_PER_HOUR,
		"MAP_PICTURE_VIEW_PER_HOUR",
	);
}

const MAP_PICTURE_BUDGET: ReadBudget = {
	eventType: "map_picture_view",
	message: "Rate limit exceeded. Try again later.",
	code: "RATE_LIMIT",
};

// A day at the edge, a year in the browser, and only ever on the canonical
// URL — card.png's directive, and for card.png's reason (og-card/handler.ts):
// the pair makes the picture's content immutable, but not whether the game
// should be served at all. Making a game private or deleting it deletes the
// stored picture (storage.ts) and purges nothing, so a day is how long a
// cached copy of a withdrawn game's picture carries on being served. The
// transformation refills from this cache, so the day bounds its copies too.
//
// Spelled as one string literal: the inventory in shared-cache-routes.test.ts
// scans source for the directive's opening.
const MAP_PICTURE_CACHE_CONTROL = "public, max-age=31536000, s-maxage=86400";

// The redirect that sends every other version pair to the canonical one, as
// card.png's does.
const REDIRECT_CACHE_CONTROL = "public, max-age=3600, s-maxage=3600";

function pngResponse(
	body: ReadableStream | Uint8Array,
	cors: Record<string, string>,
): Response {
	return new Response(body, {
		status: 200,
		headers: {
			"Content-Type": "image/png",
			"Cache-Control": MAP_PICTURE_CACHE_CONTROL,
			...cors,
			Vary: "Origin",
		},
	});
}

export async function handleGameMapPicture(
	gameId: string,
	request: Request,
	env: GamesEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);

	const limited = await enforceReadRateLimit(
		env,
		request,
		cors,
		MAP_PICTURE_BUDGET,
		mapPictureViewPerHour(env),
	);
	if (limited) return limited;

	// `is_public = 1` is the whole visibility rule: the URL is fetched with no
	// session, by the transformation or by whoever holds it. 404 on a private
	// game, as card.png answers, so an anonymous caller learns nothing about
	// whether a private game by that id exists.
	const row = await env.SHARE_DB.prepare(
		"SELECT updated_at FROM games WHERE game_id = ? AND is_public = 1",
	)
		.bind(gameId)
		.first<{ updated_at: string }>();
	if (!row) return errorResponse("Not found", 404, cors, "NOT_FOUND");

	// Only the canonical query string is drawn or served; anything else is
	// redirected to it, for card.png's two reasons (og-card/handler.ts): a URL
	// built before the game's last write keeps answering, and a made-up query
	// string cannot buy a fresh cache key, and so a fresh draw, per request.
	const url = new URL(request.url);
	const canonicalSearch = `v=${encodeURIComponent(row.updated_at)}&r=${MAP_PICTURE_VERSION}`;
	if (url.search !== `?${canonicalSearch}`) {
		url.search = canonicalSearch;
		return new Response(null, {
			status: 302,
			headers: {
				Location: url.toString(),
				"Cache-Control": REDIRECT_CACHE_CONTROL,
				...cors,
				Vary: "Origin",
			},
		});
	}

	const stamp = currentStamp(row.updated_at);
	const key = mapPictureKey(gameId);
	const endRead = beginR2Op();
	let stored: R2ObjectBody | null;
	try {
		stored = await env.SHARE_BUCKET.get(key);
	} finally {
		endRead();
	}
	if (
		stored &&
		stored.customMetadata?.v === stamp.v &&
		stored.customMetadata?.r === stamp.r
	) {
		return pngResponse(stored.body, cors);
	}
	// A stale picture's body is never read; release it rather than leave the
	// stream open for the rest of the draw.
	if (stored) await stored.body.cancel();

	const compressed = await readBlob(
		env.SHARE_BUCKET,
		`games/${gameId}.json.gz`,
		"bypass",
	);
	if (!compressed) {
		return errorResponse("Blob missing", 404, cors, "BLOB_MISSING");
	}
	const blob = JSON.parse(
		new TextDecoder().decode(
			await decompressWithLimit(compressed, MAX_BLOB_DECOMPRESSED),
		),
	) as FullGameData;
	const cityStats = blob.city_statistics as {
		cities?: Pick<CityInfo, "city_name" | "first_owner_player_xml_id">[];
	} | null;
	const picture = buildMapPictureSvg({
		// Absent from a blob no parser wrote map tiles into.
		tiles: (blob.map_tiles ?? []) as MapTile[],
		cities: cityStats?.cities ?? [],
		playerNations: (blob.player_nations ?? []) as PlayerNationEntry[],
	});
	if (!picture) {
		return errorResponse("No map data", 404, cors, "NO_MAP");
	}
	const png = await renderPng(picture.svg);

	// A failed store still serves the picture just drawn: the next request
	// draws it again, which costs time, not correctness.
	const endWrite = beginR2Op();
	try {
		await env.SHARE_BUCKET.put(key, png, {
			httpMetadata: { contentType: "image/png" },
			customMetadata: { ...stamp },
		});
	} catch (e) {
		logError("r2_put_failed", e, { game_id: gameId, key });
	} finally {
		endWrite();
	}
	return pngResponse(png, cors);
}
