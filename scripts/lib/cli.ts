// Shared CLI types and a minimal flag parser. Commands receive their
// post-subcommand argv slice plus a CommandOpts carrying global flags.

export interface CommandOpts {
	json: boolean;
	yes: boolean;
}

export interface ParsedFlags {
	positional: string[];
	flags: Record<string, string | true>;
}

// Parse argv: a token starting with `--` consumes the next token as its
// value (unless that next token is another flag or end-of-args, in which
// case the flag is boolean true). Everything else is positional.
//
// Intentionally minimal — no short flags, no `--key=value`, no array values.
// If we outgrow this, swap in a real parser.
export function parseFlags(argv: string[]): ParsedFlags {
	const positional: string[] = [];
	const flags: Record<string, string | true> = {};
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (a.startsWith("--")) {
			const name = a.slice(2);
			const next = argv[i + 1];
			if (next != null && !next.startsWith("--")) {
				flags[name] = next;
				i++;
			} else {
				flags[name] = true;
			}
		} else {
			positional.push(a);
		}
	}
	return { positional, flags };
}

export function flagInt(
	flags: Record<string, string | true>,
	name: string,
	fallback: number,
): number {
	const v = flags[name];
	if (v === undefined || v === true) return fallback;
	const n = parseInt(v, 10);
	return Number.isFinite(n) && n > 0 ? n : fallback;
}

// A flag that must be a positive integer when it is given, or undefined when
// it is absent. flagInt falls back for a bare `--flag`, `--flag 0` and
// `--flag abc`. For a cap or a sample size that fallback runs something the
// operator didn't ask for: a LIMIT 0 that reports "nothing to do", or the
// default sample. So this refuses instead.
export function flagPositiveInt(
	flags: Record<string, string | true>,
	name: string,
): number | undefined {
	if (flags[name] === undefined) return undefined;
	const n = flagInt(flags, name, 0);
	if (n <= 0) throw new Error(`--${name} takes a positive integer`);
	return n;
}

// An empty value reads as absent, so a `?? fallback` at the call site fires
// for `--flag ""` the way it does for an omitted flag. That shape arrives from
// CI, not from a typo: `gh workflow run ... -f base-url=` passes the input
// through as an empty string. Every caller of this either falls back or
// treats the flag as an optional filter, and none of them wants "". The
// ux-review `--page`, the `--from` of restore and reclone, and the
// walkthrough's `--music` and `--music-start` read through
// flagNonEmptyString instead, which refuses both.
export function flagString(
	flags: Record<string, string | true>,
	name: string,
): string | undefined {
	const v = flags[name];
	return typeof v === "string" && v !== "" ? v : undefined;
}

// A flag that must carry a value when it is given, or undefined when it is
// absent. flagString reads a bare `--flag` and `--flag ""` as absent, so the
// caller's fallback runs: the full ux-review walk for `--page`, the newest
// backup for restore's `--from`, a fresh prod export for reclone's, a
// walkthrough video with no music for `--music`, and the track from its start
// for `--music-start`. Those are runs the operator didn't ask for, so this
// refuses instead, as flagPositiveInt does. `what` names the value the flag
// takes, for the error.
export function flagNonEmptyString(
	flags: Record<string, string | true>,
	name: string,
	what: string,
): string | undefined {
	if (flags[name] === undefined) return undefined;
	const v = flagString(flags, name);
	if (v === undefined) throw new Error(`--${name} takes ${what}`);
	return v;
}

export function printJson(data: unknown): void {
	process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
}
