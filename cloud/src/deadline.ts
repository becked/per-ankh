// A time bound on work that runs behind ctx.waitUntil.
//
// The runtime cancels waitUntil work at a fixed limit after the response
// (WAIT_UNTIL_LIMIT_MS, src/lib/momentum-summary/limits.ts), and cancelled
// work runs no catch block. A call with no bound of its own, such as a model
// call, is raced against a deadline short of that limit, so the code after it
// still has time to record or report the failure.

export class DeadlineError extends Error {
	constructor(ms: number) {
		super(`no reply within ${ms} ms`);
		this.name = "DeadlineError";
	}
}

// `work`'s result, or a DeadlineError if it has not settled after `ms`. The
// work is not cancelled: it keeps running for as long as the request does.
export function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | null = null;
	const deadline = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new DeadlineError(ms)), ms);
	});
	return Promise.race([work, deadline]).finally(() => {
		if (timer != null) clearTimeout(timer);
	});
}
