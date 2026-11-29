// The two Clef variants the classifier evals compare, and what each costs
// (npm run eval:screenshots and npm run eval:guides).
//
// The variant lives in two places in a request: the model path and the body's
// required `model` field, which matches ^\s*(clef|clef-flash)\s*$. A swap moves
// both or the call returns 400.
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
