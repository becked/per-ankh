// An ExecutionContext for unit tests. It collects what the code under test
// hands to waitUntil, so a test can await that work instead of racing it.
// stats/cache.test.ts and video/cache.test.ts share it.
//
// **Not worker code.** Nothing in the dispatch graph imports this. It lives in
// src/ beside source-files.ts, the other helper the unit tests share.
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
