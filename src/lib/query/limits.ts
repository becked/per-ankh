// Explore limits that both sides of the wire need.
//
// The Worker refuses a longer question (AskQuestionSchema,
// cloud/src/schemas/query.ts), and every input that takes a question caps its
// length at the same number. It lives here for the reason
// src/lib/screenshots/limits.ts does: a number two modules agree on by hand
// drifts.

// A question is one sentence. A few hundred characters leaves room for a long
// tournament name and two player names.
export const ASK_QUESTION_MAX = 300;
