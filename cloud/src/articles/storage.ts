// Where an article's images live and how they are removed (issue #401).
//
// The bytes are in SCREENSHOT_BUCKET under articles/{article_id}/, served from the
// same public image host as game screenshots. The key layout and the address
// are src/lib/articles/public-urls.ts, which the admin CLI reads too.
//
// Removal is the screenshot shape (screenshots/storage.ts): the object out of
// R2, then its address out of the edge cache. The objects are public and
// edge-cached with no Worker in the read path, so a deleted object that was not
// purged keeps being served.

import {
	deleteObjectsUnderPrefix,
	type ScreenshotStorageEnv,
	type ScreenshotUrlEnv,
} from "../screenshots/storage";
import { purgeUrls } from "../screenshots/purge";
import { beginR2Op, logError } from "../log";
import {
	articleImagePrefix,
	articleImagePublicUrls,
	articleImageUrl,
} from "../../../src/lib/articles/public-urls";

export function articleImageAddress(
	env: ScreenshotUrlEnv,
	r2Key: string,
): string {
	return articleImageUrl(env.SCREENSHOT_BASE_URL, r2Key);
}

// The address prefix every image `src` in this article's documents must carry.
// The schema (schemas/article.ts) matches it, and the image id follows it.
export function articleImageSrcPrefix(
	env: ScreenshotUrlEnv,
	articleId: string,
): string {
	return articleImageAddress(env, articleImagePrefix(articleId));
}

// One object, deleted, with no purge: for bytes no reader was ever sent, like
// the upload whose row insert failed. A failure is logged as `orphaned_blob`,
// because nothing else will notice the object.
export async function deleteArticleImageObject(
	env: ScreenshotStorageEnv,
	r2Key: string,
	imageId: string,
): Promise<void> {
	const endDelete = beginR2Op();
	try {
		await env.SCREENSHOT_BUCKET.delete(r2Key);
	} catch (e) {
		logError("orphaned_blob", e, { image_id: imageId });
	} finally {
		endDelete();
	}
}

// One image, out of the bucket and the edge. The sweep's removal.
export async function removeArticleImage(
	env: ScreenshotStorageEnv,
	r2Key: string,
	imageId: string,
): Promise<void> {
	await deleteArticleImageObject(env, r2Key, imageId);
	await purgeUrls(env, articleImagePublicUrls(env.SCREENSHOT_BASE_URL, r2Key), {
		image_id: imageId,
	});
}

// Every image of one article, listed from the bucket rather than read from D1,
// for the reason deleteGameScreenshots gives: the list also finds an object
// whose row insert failed. The author's delete and the admin takedown call it.
export async function deleteArticleImages(
	env: ScreenshotStorageEnv,
	articleId: string,
): Promise<void> {
	await deleteObjectsUnderPrefix(
		env,
		articleImagePrefix(articleId),
		(key) => articleImagePublicUrls(env.SCREENSHOT_BASE_URL, key),
		{ article_id: articleId },
	);
}
