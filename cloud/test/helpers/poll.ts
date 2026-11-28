// Waits for work that lands after the response: what a handler hands to
// ctx.waitUntil, or a write it starts and does not await. Checks `done` every
// 10 ms, up to 50 times. It returns without throwing when time runs out, so the
// caller's own assertion reports the failure.
export async function pollUntil(
	done: () => boolean | Promise<boolean>,
): Promise<void> {
	for (let i = 0; i < 50 && !(await done()); i++) {
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
}
