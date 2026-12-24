// Article cleanup for the destructive admin commands (issue #401).

import { articleImageUrlsFor, purgeUrls } from "../purge";
import {
	d1Batch,
	d1Query,
	r2DeleteMany,
	screenshotBucketName,
	sqlStr,
} from "../wrangler";
import { info, warn } from "../../lib/format";

// Every article a user wrote, its images (objects and edge cache), and every
// reference the user holds on someone else's article. `nuke-user` runs it before
// the users delete: articles, article_images and article_reports reference
// users(user_id) without ON DELETE, and D1 enforces foreign keys.
//
// The image keys are read from D1 before the DELETE cascades their rows away,
// for the reason deleteGames gives: wrangler has no object-list command.
export async function deleteUserArticles(userId: string): Promise<void> {
	const id = sqlStr(userId);
	const imageRows = await d1Query<{ r2_key: string }>(
		`SELECT i.r2_key FROM article_images i
		 JOIN articles g ON g.article_id = i.article_id
		 WHERE g.user_id = ${id}`,
	);
	if (imageRows.length > 0) {
		const keys = imageRows.map((r) => r.r2_key);
		info(`Deleting ${keys.length} article image object(s)...`);
		const summary = await r2DeleteMany(keys, 10, screenshotBucketName());
		info(
			`Article images: ok=${summary.ok} missing=${summary.missing} failed=${summary.failed}`,
		);
		for (const err of summary.errors.slice(0, 5)) warn(err);
		await purgeUrls(articleImageUrlsFor(keys));
	}

	info("Deleting articles and clearing article references...");
	await d1Batch([
		// Reports this user filed on other articles: NOT NULL and part of the key,
		// so deleted rather than nulled.
		`DELETE FROM article_reports WHERE reporter_user_id = ${id}`,
		// Decisions this user made as an admin. The decision stands; only the
		// name on it goes.
		`UPDATE article_reports SET resolved_by = NULL WHERE resolved_by = ${id}`,
		`UPDATE articles SET featured_by = NULL WHERE featured_by = ${id}`,
		`UPDATE articles SET taken_down_by = NULL WHERE taken_down_by = ${id}`,
		// Their own articles. Cascades article_images and article_reports.
		`DELETE FROM articles WHERE user_id = ${id}`,
	]);
}
