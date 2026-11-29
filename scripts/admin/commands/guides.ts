// Guide cleanup for the destructive admin commands (issue #401).

import { guideImageUrlsFor, purgeUrls } from "../purge";
import {
	d1Batch,
	d1Query,
	r2DeleteMany,
	screenshotBucketName,
	sqlStr,
} from "../wrangler";
import { info, warn } from "../../lib/format";

// Every guide a user wrote, its images (objects and edge cache), and every
// reference the user holds on someone else's guide. `nuke-user` runs it before
// the users delete: guides, guide_images and guide_reports reference
// users(user_id) without ON DELETE, and D1 enforces foreign keys.
//
// The image keys are read from D1 before the DELETE cascades their rows away,
// for the reason deleteGames gives: wrangler has no object-list command.
export async function deleteUserGuides(userId: string): Promise<void> {
	const id = sqlStr(userId);
	const imageRows = await d1Query<{ r2_key: string }>(
		`SELECT i.r2_key FROM guide_images i
		 JOIN guides g ON g.guide_id = i.guide_id
		 WHERE g.user_id = ${id}`,
	);
	if (imageRows.length > 0) {
		const keys = imageRows.map((r) => r.r2_key);
		info(`Deleting ${keys.length} guide image object(s)...`);
		const summary = await r2DeleteMany(keys, 10, screenshotBucketName());
		info(
			`Guide images: ok=${summary.ok} missing=${summary.missing} failed=${summary.failed}`,
		);
		for (const err of summary.errors.slice(0, 5)) warn(err);
		await purgeUrls(guideImageUrlsFor(keys));
	}

	info("Deleting guides and clearing guide references...");
	await d1Batch([
		// Reports this user filed on other guides: NOT NULL and part of the key,
		// so deleted rather than nulled.
		`DELETE FROM guide_reports WHERE reporter_user_id = ${id}`,
		// Decisions this user made as an admin. The decision stands; only the
		// name on it goes.
		`UPDATE guide_reports SET resolved_by = NULL WHERE resolved_by = ${id}`,
		`UPDATE guides SET featured_by = NULL WHERE featured_by = ${id}`,
		`UPDATE guides SET taken_down_by = NULL WHERE taken_down_by = ${id}`,
		// Their own guides. Cascades guide_images and guide_reports.
		`DELETE FROM guides WHERE user_id = ${id}`,
	]);
}
