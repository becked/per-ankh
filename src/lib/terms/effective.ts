// When the current rules took effect (issue #401).
//
// One rules text covers screenshot uploads and article publishing
// (src/lib/terms/Terms.svelte). An account whose acceptance is older than this
// instant has agreed to earlier rules, so the upload and publish endpoints
// refuse it with 403 TERMS_NOT_ACCEPTED until it accepts again.
//
// A change to the rules ships with a new value here in the same deploy. The
// rules are what may be posted, how it is screened and what may be removed. An
// edit that only rewords the text keeps the value, because an earlier
// acceptance still covers it. Set the value to the day the deploy goes out: an
// earlier instant lets an acceptance of the old rules made in between count for
// the new ones.
//
// Shared because the Worker gates on it (cloud/src/terms.ts) and the account
// page states whether the account's acceptance is current. No browser APIs.
export const TERMS_EFFECTIVE_AT = "2026-11-29T00:00:00Z";

// Whether an acceptance instant (ISO, from GET /v1/auth/me) covers the current
// rules text.
export function acceptsCurrentTerms(acceptedAt: string | null): boolean {
	return (
		acceptedAt != null &&
		Date.parse(acceptedAt) >= Date.parse(TERMS_EFFECTIVE_AT)
	);
}
