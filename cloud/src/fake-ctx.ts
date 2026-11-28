// An ExecutionContext for tests. It collects what the code under test hands
// to waitUntil, so a test can await that work instead of racing it.
// stats/cache.test.ts, video/cache.test.ts and the security-events integration
// test share it.
//
// **Not worker code.** Nothing in the dispatch graph imports this. It lives in
// src/ for the reason source-files.ts gives: cloud/tsconfig.json type-checks
// src/ only.
export function fakeCtx(): {
	ctx: ExecutionContext;
	settled: () => Promise<unknown>;
} {
	const pending: Promise<unknown>[] = [];
	const ctx = {
		waitUntil: (p: Promise<unknown>) => {
			pending.push(p);
		},
	} as unknown as ExecutionContext;
	return { ctx, settled: () => Promise.all(pending) };
}
