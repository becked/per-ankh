// The articles API under its old name, `guides`, for one release (issue #522).
//
// Two callers still send the old paths after the Worker deploys. A tab open
// across the deploy keeps the old build until its next cross-route navigation,
// and an editor in one would stop saving. The old frontend also serves pages
// until its own deploy, which follows the Worker's, and its home page fails to
// render without the `guides` list.
//
// So a request for an old path is served by the article route, and a JSON answer
// goes back with the keys the old build reads. The profile's `has_guides` flag
// is the one old key on a path that did not change, so users.ts sends it.
// Delete this module, its call in index.ts and that flag in the release after
// the rename.

const LEGACY_PATH = /^(\/v1\/(?:admin\/|users\/[^/]+\/)?)guides(?=\/|$)/;

// The keys of a serialized body. A quote inside a string value is written \",
// so text an author wrote cannot match.
const RENAMED_KEYS = /"article(_id|s)?":/g;

export async function serveLegacyArticlePaths(
	request: Request,
	serve: (request: Request) => Promise<Response>,
): Promise<Response> {
	const url = new URL(request.url);
	const pathname = url.pathname.replace(LEGACY_PATH, "$1articles");
	if (pathname === url.pathname) return serve(request);
	url.pathname = pathname;
	const response = await serve(new Request(url, request));
	if (!response.headers.get("Content-Type")?.startsWith("application/json")) {
		return response;
	}
	const body = await response.text();
	return new Response(body.replace(RENAMED_KEYS, '"guide$1":'), response);
}
