// The nightly sweep of article images no document references (issue #401).
//
// An author uploads an image into the editor, then deletes it from the text;
// the row and the object stay until this runs. An image is kept while either
// the working or the published document names it, because a refused publish of
// changes leaves the old published text live, images included.
//
// The age floor keeps an image that was just uploaded: the editor inserts it
// into the document and the autosave that records the reference lands a moment
// later. A day is far past that.
//
// The reference check is a substring match on the image id, a 21-character
// nanoid, in the stored JSON. A false match only keeps an image a day longer.

import { removeArticleImage } from "./storage";
import type { ScreenshotStorageEnv } from "../screenshots/storage";

export interface ArticleSweepEnv extends ScreenshotStorageEnv {
	SHARE_DB: D1Database;
}

// Enough for one night's leftovers; anything over it is swept the next night.
const SWEEP_BATCH = 200;

export async function sweepArticleImages(
	env: ArticleSweepEnv,
): Promise<number> {
	const rows = await env.SHARE_DB.prepare(
		`SELECT i.image_id, i.r2_key
		 FROM article_images i
		 JOIN articles g ON g.article_id = i.article_id
		 WHERE i.created_at < datetime('now', '-1 day')
		   AND instr(g.working_doc, i.image_id) = 0
		   AND instr(COALESCE(g.published_doc, ''), i.image_id) = 0
		 LIMIT ?`,
	)
		.bind(SWEEP_BATCH)
		.all<{ image_id: string; r2_key: string }>();
	const unreferenced = rows.results ?? [];
	for (const row of unreferenced) {
		// The row first, then the object and its address, the order every
		// removal here takes: a reader consults the row.
		await env.SHARE_DB.prepare("DELETE FROM article_images WHERE image_id = ?")
			.bind(row.image_id)
			.run();
		await removeArticleImage(env, row.r2_key, row.image_id);
	}
	return unreferenced.length;
}
