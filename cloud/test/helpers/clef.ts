// The screenshot gate's answer, for the tests that stub env.AI.
//
// The test isolate has no AI binding (vitest.config.mts), so every test that
// reaches the gate replaces env.AI with a stub. Each test file installs its
// own, because the files control it differently. The answer they return is
// shared: it is the shape readClefAnswers narrows, so a change to that shape is
// made here once.

import { SCORE_ID } from "../../src/screenshots/clef";

// A clean accept under the shipped bands: well inside is_old_world's floor and
// well under all three reject-direction floors.
export const CLEAN_IMAGE: Record<string, number> = {
	is_old_world: 0.8,
	contains_nsfw: 0.02,
	contains_gore: 0.03,
	is_a_photograph: 0.03,
};

// One `noul` answer per question id, the form every Clef question but the
// screenshot score takes. The article text gate's stub answers with this alone.
export function noulAnswers(
	nouls: Record<string, number>,
): Record<string, unknown> {
	return Object.fromEntries(
		Object.entries(nouls).map(([id, noul]) => [id, { type: "noul", noul }]),
	);
}

export function clefImageResponse(
	nouls: Record<string, number>,
): Record<string, unknown> {
	const answers = noulAnswers(nouls);
	answers[SCORE_ID] = {
		type: "score",
		score: 3.6,
		legend: {},
		probabilities: { "0": 0.01, "1": 0.02, "2": 0.07, "3": 0.3, "4": 0.6 },
		confidence: 0.9,
	};
	return { model: "clef", answers, usage: { input_tokens: 1742 } };
}
