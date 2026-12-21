// Where a game's map picture is stored, and how it is taken away.
//
// One object per game, in SHARE_BUCKET rather than the public screenshots
// bucket: the picture is only ever served through the Worker (handler.ts),
// which checks the game is public on every request that reaches it. A redraw
// replaces the object, so a game never holds more than one, however often it
// is reparsed. The object's metadata records the `updated_at` and renderer
// version it was drawn for, which is how the handler knows whether it is
// current.

import {
	MAP_PICTURE_VERSION,
	mapPictureKey,
} from "../../../src/lib/map-picture";
import { beginR2Op, logError } from "../log";

// What a stored picture was drawn for. `r` is a string because R2 metadata
// values are.
interface MapPictureStamp {
	v: string;
	r: string;
}

export function currentStamp(updatedAt: string): MapPictureStamp {
	return { v: updatedAt, r: String(MAP_PICTURE_VERSION) };
}

// Deletes a game's stored picture. Called when a game is made private or
// deleted.
//
// Nothing purges the picture's cached copies. The shared cache in front of
// the Worker keeps one for up to its `s-maxage` of a day (handler.ts), and
// the transformation refills from it, so a picture of a game made private or
// deleted can be served for up to a day, as the link-preview card can
// (../og-card/handler.ts).
export async function removeMapPicture(
	env: { SHARE_BUCKET: R2Bucket },
	gameId: string,
): Promise<void> {
	const key = mapPictureKey(gameId);
	const end = beginR2Op();
	try {
		await env.SHARE_BUCKET.delete(key);
	} catch (e) {
		// Logged, not fatal, like the game blob's own delete: the removal it
		// is part of has already happened.
		logError("r2_delete_failed", e, { game_id: gameId, key });
	} finally {
		end();
	}
}
