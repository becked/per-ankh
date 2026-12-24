// When the current rules text took effect (issue #401).
//
// One rules text covers screenshot uploads and article publishing
// (src/lib/terms/Terms.svelte). An account whose acceptance is older than this
// instant has agreed to an earlier text, so the upload and publish endpoints
// refuse it with 403 TERMS_NOT_ACCEPTED until it accepts again.
//
// An edit to the rules text and a new value here ship in the same deploy. Set
// it to the day that deploy goes out: an earlier instant lets an acceptance of
// the old text made in between count for the new one.
//
// Shared because the Worker gates on it (cloud/src/terms.ts) and the account
// page states whether the account's acceptance is current. No browser APIs.
export const TERMS_EFFECTIVE_AT = "2026-12-24T00:00:00Z";

// Whether an acceptance instant (ISO, from GET /v1/auth/me) covers the current
// rules text.
export function acceptsCurrentTerms(acceptedAt: string | null): boolean {
	return (
		acceptedAt != null &&
		Date.parse(acceptedAt) >= Date.parse(TERMS_EFFECTIVE_AT)
	);
}
