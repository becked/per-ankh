// The addresses of a game's map picture. Every piece of code that shows or
// stores one reads them from here, so they all name it the same way;
// `git grep -n 'lib/map-picture'` finds them.
//
// No `$lib` imports: the Worker and the CLI import this module.

// The second segment of the picture's cache key, beside the game's
// `updated_at`. Bump it whenever a change alters what a picture looks like:
// cloud/src/map-picture/picture-svg.ts, the art it draws, or a module it
// draws by, such as $lib/map/territory-outline. The stored picture and every
// cached copy are keyed on the pair, so nothing else makes a deploy of a new
// renderer reach a game that has not changed. The handler redraws a
// stored picture whose version is not this one.
export const MAP_PICTURE_VERSION = 2;

// The one Cloudflare Images transformation the picture is shown through: the
// stored PNG re-encoded to WebP or AVIF, whichever the browser accepts. One
// variant per picture, so each counts once per calendar month against the
// zone's transformations. A caller crops it to its own box (`object-cover`)
// rather than asking for a second size.
const TRANSFORM_OPTIONS = "format=auto";

// The stored picture's key in the shares bucket: one per game, replaced on
// each redraw (cloud/src/map-picture/storage.ts).
export function mapPictureKey(gameId: string): string {
	return `maps/${gameId}.png`;
}

// The Worker's own URL for the picture, the source the transformation reads.
// `apiBase` is the API's base URL with its /v1 path, as API_BASE is.
export function mapPictureSourceUrl(
	apiBase: string,
	gameId: string,
	updatedAt: string,
): string {
	const v = encodeURIComponent(updatedAt);
	return `${apiBase}/games/${gameId}/map.png?v=${v}&r=${MAP_PICTURE_VERSION}`;
}

// The transformation, relative to the page so it is served on the site's own
// host. The source is absolute and on the same zone, which transformations
// allow by default, and the site's own host is what keeps the picture inside
// the CSP's img-src 'self'.
export function mapPictureTransformedUrl(sourceUrl: string): string {
	return `/cdn-cgi/image/${TRANSFORM_OPTIONS}/${sourceUrl}`;
}
