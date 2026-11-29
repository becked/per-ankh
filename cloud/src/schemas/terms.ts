// Valibot schema for POST /v1/users/me/terms.

import * as v from "valibot";

// An explicit affirmative in the body rather than an empty POST: this records
// that a person agreed to something, so the request carries the agreement
// instead of the route implying it.
export const AcceptTermsSchema = v.object({
	accepted: v.literal(true),
});
