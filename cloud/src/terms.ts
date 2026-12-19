// The rules acceptance that screenshot uploads and guide publishing require
// (issues #289 and #401).
//
// `users.terms_accepted_at` is when the account last accepted the rules text.
// TERMS_EFFECTIVE_AT (src/lib/terms/effective.ts) is when the current text took
// effect. An acceptance older than that instant is an agreement to an earlier
// text, so the gate refuses it and the client shows the rules again.
//
// Three writers gate on it: the screenshot upload, the guide image upload, and
// the guide publish. Each calls termsGate first, before anything that costs a
// classifier call.

import { setSecurityReason } from "./log";
import { AcceptTermsSchema } from "./schemas/terms";
import { sessionFromRequest, type SessionEnv } from "./session";
import type { QueryableD1 } from "./d1";
import {
	cloudCorsHeaders,
	errorResponse,
	isoInstantSql,
	jsonResponse,
	parseJsonBody,
} from "./util";
import { TERMS_EFFECTIVE_AT } from "../../src/lib/terms/effective";

export interface TermsEnv extends SessionEnv {
	SHARE_DB: QueryableD1;
	ALLOWED_ORIGINS: string;
}

// The column holds D1's datetime('now') text. datetime(?) turns the ISO
// constant into the same shape, so the comparison is between two strings of
// one format.
const CURRENT_TERMS_WHERE = "terms_accepted_at >= datetime(?)";

// The refusal, or null when the account has accepted the current text.
//
// The security tee classifies by status, so this 403 would otherwise be teed
// to Skiff as `auth_fail`. It is the designed first step of a first upload or
// publish, and the first step after every rules change, so the handler labels
// it `terms_gate` instead (docs/security-events.md).
export async function termsGate(
	env: TermsEnv,
	userId: string,
	cors: Record<string, string>,
): Promise<Response | null> {
	const row = await env.SHARE_DB.prepare(
		`SELECT 1 AS ok FROM users WHERE user_id = ? AND ${CURRENT_TERMS_WHERE}`,
	)
		.bind(userId, TERMS_EFFECTIVE_AT)
		.first<{ ok: number }>();
	if (row) return null;
	setSecurityReason("terms_gate");
	return errorResponse(
		"Accept the current rules before uploading or publishing",
		403,
		cors,
		"TERMS_NOT_ACCEPTED",
	);
}

interface TermsRow {
	terms_accepted_at: string | null;
}

// POST /v1/users/me/terms — accept the current rules text.
//
// Idempotent per text: an acceptance that already covers the current text
// keeps its timestamp, so a second POST returns the first one. An acceptance
// of an earlier text is replaced with now. What the column records is when the
// account agreed to the text in force, and a re-POST is not a second
// agreement.
//
// No endpoint revokes an acceptance, because removing the uploaded screenshots
// or guides is the reversible act.
export async function handleAcceptTerms(
	request: Request,
	env: TermsEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);

	const session = await sessionFromRequest(env, request);
	if (!session) return errorResponse("Unauthorized", 401, cors, "UNAUTHORIZED");

	const body = await parseJsonBody(request, AcceptTermsSchema, cors);
	if (!body.ok) return body.response;

	const row = await env.SHARE_DB.prepare(
		`UPDATE users
		    SET terms_accepted_at =
		          CASE WHEN terms_accepted_at IS NOT NULL AND ${CURRENT_TERMS_WHERE}
		               THEN terms_accepted_at ELSE datetime('now') END
		  WHERE user_id = ?
		 RETURNING ${isoInstantSql("terms_accepted_at")} AS terms_accepted_at`,
	)
		.bind(TERMS_EFFECTIVE_AT, session.data.user_id)
		.first<TermsRow>();
	if (!row || row.terms_accepted_at == null) {
		// No users row behind a live session: the session outlived the account.
		return errorResponse("Not found", 404, cors, "NOT_FOUND");
	}

	return jsonResponse({ terms_accepted_at: row.terms_accepted_at }, 200, cors);
}
