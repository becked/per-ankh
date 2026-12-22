import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DeadlineError, withDeadline } from "./deadline";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("withDeadline", () => {
	it("gives the work's result when it settles first", async () => {
		const work = new Promise<string>((resolve) => {
			setTimeout(() => resolve("done"), 10);
		});
		const bounded = withDeadline(work, 1000);
		await vi.advanceTimersByTimeAsync(10);
		expect(await bounded).toBe("done");
		// The deadline's timer is cleared, so nothing is left to fire.
		expect(vi.getTimerCount()).toBe(0);
	});

	it("rejects with a DeadlineError when the work is still running", async () => {
		const bounded = withDeadline(new Promise<never>(() => {}), 1000);
		const settled = expect(bounded).rejects.toBeInstanceOf(DeadlineError);
		await vi.advanceTimersByTimeAsync(1000);
		await settled;
	});

	it("passes on the work's own rejection", async () => {
		const failure = new Error("failed");
		await expect(withDeadline(Promise.reject(failure), 1000)).rejects.toBe(
			failure,
		);
	});
});
