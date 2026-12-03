// Overriding a Worker var for one test.

import { env } from "cloudflare:test";

// Sets one env var for the length of `body`, and puts the configured value
// back afterwards, as the limit tests need.
export async function withVar(
	name: string,
	value: string,
	body: () => Promise<void>,
): Promise<void> {
	const vars = env as unknown as Record<string, string | undefined>;
	const before = vars[name];
	vars[name] = value;
	try {
		await body();
	} finally {
		vars[name] = before;
	}
}
