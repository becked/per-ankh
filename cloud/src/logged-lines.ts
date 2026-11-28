// The lines a console.log spy captured, parsed. log.ts writes every line as one
// JSON object through console.log, so a test reads the worker's log events back
// here and filters them by `event`. stats/cache.test.ts and the user stats
// integration test share it.
//
// **Not worker code.** Nothing in the dispatch graph imports this. It lives in
// src/ for the reason source-files.ts gives: cloud/tsconfig.json type-checks
// src/ only.
export function loggedLines(spy: {
	mock: { calls: unknown[][] };
}): Record<string, unknown>[] {
	return spy.mock.calls.map(
		(c) => JSON.parse(String(c[0])) as Record<string, unknown>,
	);
}
