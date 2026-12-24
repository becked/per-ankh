// Where an article image is stored and the address it is served at (issue #401).
//
// The sibling of src/lib/screenshots/public-urls.ts, and shared for its
// reason: the Worker builds these addresses and purges them when an image goes,
// and `./per-ankh admin nuke-user` deletes a user's article images from a Node
// script with no bindings, so it has to purge the same addresses.
//
// An article image has one address: the stored object itself. There is no
// thumbnail transformation, because each transformation variant counts against
// the zone's monthly free tier, which the screenshot tiles already fill
// (src/lib/screenshots/public-urls.ts). The article renders the stored WebP,
// which is at most 1600 px on its long edge.

import { screenshotObjectUrl } from "../screenshots/public-urls";

// Article images share SCREENSHOT_BUCKET with game screenshots, under their own
// root, so the game-delete path's prefix listing never reaches them.
//
// The root keeps the name articles were first stored under. The key is part of
// the image's public address, and every stored document holds that address as
// the image's `src`, so a new root would mean copying each object and rewriting
// each document.
export const ARTICLE_IMAGE_KEY_ROOT = "guides/";

export function articleImagePrefix(articleId: string): string {
	return `${ARTICLE_IMAGE_KEY_ROOT}${articleId}/`;
}

export function articleImageKey(articleId: string, imageId: string): string {
	return `${articleImagePrefix(articleId)}${imageId}.webp`;
}

export function articleImageUrl(baseUrl: string, r2Key: string): string {
	return screenshotObjectUrl(baseUrl, r2Key);
}

// Every cached address of one article image: what a removal has to purge.
export function articleImagePublicUrls(
	baseUrl: string,
	r2Key: string,
): string[] {
	return [articleImageUrl(baseUrl, r2Key)];
}
