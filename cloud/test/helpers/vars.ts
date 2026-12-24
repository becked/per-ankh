// Overriding Worker vars in a test.

import { env } from "cloudflare:test";

type Vars = Record<string, string | undefined>;

// Sets env vars and returns the function that puts the configured values
// back. `undefined` unsets a var, for a test of the state where it is missing.
// For vars a whole file needs: call it in beforeAll and the result in afterAll.
export function setVars(values: Vars): () => void {
	const vars = env as unknown as Vars;
	const before: Vars = {};
	for (const [name, value] of Object.entries(values)) {
		before[name] = vars[name];
		setVar(vars, name, value);
	}
	return () => {
		for (const [name, value] of Object.entries(before)) {
			setVar(vars, name, value);
		}
	};
}

// Sets one env var for the length of `body`, and puts the configured value
// back afterwards, as the limit tests need.
export async function withVar(
	name: string,
	value: string | undefined,
	body: () => Promise<void>,
): Promise<void> {
	const restore = setVars({ [name]: value });
	try {
		await body();
	} finally {
		restore();
	}
}

function setVar(vars: Vars, name: string, value: string | undefined): void {
	if (value === undefined) delete vars[name];
	else vars[name] = value;
}
