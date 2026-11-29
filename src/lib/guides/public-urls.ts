// Where a guide image is stored and the address it is served at (issue #401).
//
// The sibling of src/lib/screenshots/public-urls.ts, and shared for its
// reason: the Worker builds these addresses and purges them when an image goes,
// and `./per-ankh admin nuke-user` deletes a user's guide images from a Node
// script with no bindings, so it has to purge the same addresses.
//
// A guide image has one address: the stored object itself. There is no
// thumbnail transformation, because each transformation variant counts against
// the zone's monthly free tier, which the screenshot tiles already fill
// (src/lib/screenshots/public-urls.ts). The article renders the stored WebP,
// which is at most 1600 px on its long edge.

import { screenshotObjectUrl } from "../screenshots/public-urls";

// Guide images share SCREENSHOT_BUCKET with game screenshots, under their own
// root, so the game-delete path's prefix listing never reaches them.
export const GUIDE_IMAGE_KEY_ROOT = "guides/";

export function guideImagePrefix(guideId: string): string {
	return `${GUIDE_IMAGE_KEY_ROOT}${guideId}/`;
}

export function guideImageKey(guideId: string, imageId: string): string {
	return `${guideImagePrefix(guideId)}${imageId}.webp`;
}

export function guideImageUrl(baseUrl: string, r2Key: string): string {
	return screenshotObjectUrl(baseUrl, r2Key);
}

// Every cached address of one guide image: what a removal has to purge.
export function guideImagePublicUrls(baseUrl: string, r2Key: string): string[] {
	return [guideImageUrl(baseUrl, r2Key)];
}
