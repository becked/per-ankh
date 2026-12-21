// The two answers of an image route whose URL carries a version pair, such as
// card.png (og-card/handler.ts): the redirect from any other query string to
// the canonical one, and the image itself. Each route decides what its pair
// is and how long its image is cached; this is the part they share.

// The redirect that sends every other version pair to the canonical one.
// Storable, so a URL doing the rounds in a chat costs one D1 read an hour
// rather than one per fetch, and shorter than the image's own entry, so a game
// written during that hour is picked up by the next fetch.
const REDIRECT_CACHE_CONTROL = "public, max-age=3600, s-maxage=3600";

// A 302 to `canonicalSearch` when the request's query string is anything
// else, and null when it is that string already. The whole search string is
// compared, since it is what the edge keys on. No loop is possible: the
// redirect target is `canonicalSearch`, whatever the request carried.
export function canonicalRedirect(
	request: Request,
	canonicalSearch: string,
	cors: Record<string, string>,
): Response | null {
	const url = new URL(request.url);
	if (url.search === `?${canonicalSearch}`) return null;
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

// The image at the canonical URL, under the route's own Cache-Control.
export function pngResponse(
	body: ReadableStream | Uint8Array,
	cacheControl: string,
	cors: Record<string, string>,
): Response {
	return new Response(body, {
		status: 200,
		headers: {
			"Content-Type": "image/png",
			"Cache-Control": cacheControl,
			...cors,
			Vary: "Origin",
		},
	});
}
