// Overriding a Worker var for one test.

import { env } from "cloudflare:test";

type Vars = Record<string, string | undefined>;

// Sets one env var for the length of `body`, and puts the configured value
// back afterwards, as the limit tests need. `undefined` unsets the var, for a
// test of the state where it is missing.
export async function withVar(
	name: string,
	value: string | undefined,
	body: () => Promise<void>,
): Promise<void> {
	const vars = env as unknown as Vars;
	const before = vars[name];
	setVar(vars, name, value);
	try {
		await body();
	} finally {
		setVar(vars, name, before);
	}
}

function setVar(vars: Vars, name: string, value: string | undefined): void {
	if (value === undefined) delete vars[name];
	else vars[name] = value;
}
