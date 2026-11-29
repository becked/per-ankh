// The two Clef variants the classifier evals compare, what each costs, and the
// call that runs a request on one (npm run eval:screenshots and npm run
// eval:guides).
//
// The variant lives in two places in a request: the model path and the body's
// required `model` field, which matches ^\s*(clef|clef-flash)\s*$. A swap moves
// both or the call returns 400.

import { runWorkersAi, type WorkersAiCredentials } from "./workers-ai";

export const CLEF_VARIANTS = ["clef-flash", "clef"] as const;
export type ClefVariant = (typeof CLEF_VARIANTS)[number];

// $ per million input tokens, from the model pages, read 2026-10-09. Clef
// bills input only; output tokens are free.
export const CLEF_PRICE_PER_M_INPUT: Record<ClefVariant, number> = {
	"clef-flash": 0.038,
	clef: 0.24,
};

export function isClefVariant(s: string): s is ClefVariant {
	return (CLEF_VARIANTS as readonly string[]).includes(s);
}

const RETRY_DELAYS_MS = [1000, 2000, 4000];

// One Clef request on one variant. `label` starts every error message. The
// result is returned unread: each eval narrows it with the reader the Worker
// uses on the binding's answer, so the two cannot disagree about what a
// malformed answer means.
export function runClef(
	credentials: WorkersAiCredentials,
	variant: ClefVariant,
	body: unknown,
	label: string,
): Promise<unknown> {
	return runWorkersAi(credentials, {
		model: `@cf/cloudflare/${variant}`,
		body,
		label,
		retryDelaysMs: RETRY_DELAYS_MS,
	});
}
