// Explore copy that is printed outside the site too. One definition, so
// every surface reads the same.
//
// Relative imports only, as in vocabulary-rosters.ts: the Worker imports this
// module across the package boundary.

// What leads a refused question's message. The Worker's message follows it:
// the model's reason for an unsupported question, the failed check for an
// unmatched one.
export const ASK_UNSUPPORTED_LEAD = "Explore can't answer that.";
export const ASK_UNMATCHED_LEAD = "Couldn't turn that into a query.";

// An answer with no rows.
export const NO_ROWS_MESSAGE = "No games match this question.";

// The label for a row whose value the save does not record, where the
// column's vocabulary has no `nullLabel` of its own.
export const NOT_RECORDED_LABEL = "Not recorded";
