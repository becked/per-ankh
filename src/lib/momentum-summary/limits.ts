// Momentum summary limits that two sides of the wire both need (issue #406).
//
// The Worker sizes an attempt's model call to fit inside the waitUntil limit
// (cloud/src/momentum-summary/summary.ts). Game detail's momentum chart
// (GameMomentum.svelte) stops waiting for a summary at the same limit,
// because no attempt can still be running after it. It lives here rather than in either consumer for the reason
// $lib/screenshots/limits.ts gives: a number two modules agree on by hand is a
// number that drifts.

// ctx.waitUntil work is cancelled 30 seconds after the response is sent, and
// the limit is shared by every waitUntil call of the request (Cloudflare
// Workers documentation, "Context"). GET /v1/games/:id already starts one, the
// blob-cache fill.
export const WAIT_UNTIL_LIMIT_MS = 30_000;
