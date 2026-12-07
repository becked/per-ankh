// An off switch that is one SESSIONS_KV key: a missing key means on and a
// present key means off. `admin ask` and `admin momentum-summary` each own one.

import { confirmYesNo } from "../lib/confirm";
import { type CommandOpts } from "../lib/cli";
import { ok, warn } from "../lib/format";
import { getTarget, kvBulkDelete, kvList, kvPut } from "./wrangler";

export interface KvSwitch {
	key: string;
	// What the switch turns off, as written mid-sentence: "Explore ask".
	name: string;
}

// Whether the key exists. Listed by prefix rather than read, because a list
// answers "is it there" without depending on what the value says.
export async function isSwitchedOff(key: string): Promise<boolean> {
	const keys = await kvList(key);
	return keys.some((k) => k.name === key);
}

function capitalized(name: string): string {
	return name.charAt(0).toUpperCase() + name.slice(1);
}

export async function switchOff(s: KvSwitch, opts: CommandOpts): Promise<void> {
	if (await isSwitchedOff(s.key)) {
		warn(`${capitalized(s.name)}: already off on ${getTarget()}.`);
		return;
	}
	if (
		!opts.yes &&
		!(await confirmYesNo(`Switch ${s.name} OFF on ${getTarget()}?`))
	) {
		warn("Aborted.");
		return;
	}
	// The value records when it was switched off. The Worker reads only
	// whether the key exists.
	await kvPut(s.key, new Date().toISOString());
	ok(
		`${capitalized(s.name)} switched off on ${getTarget()}. Every location within about a minute.`,
	);
}

export async function switchOn(s: KvSwitch, opts: CommandOpts): Promise<void> {
	if (!(await isSwitchedOff(s.key))) {
		warn(`${capitalized(s.name)}: already on on ${getTarget()}.`);
		return;
	}
	if (
		!opts.yes &&
		!(await confirmYesNo(`Switch ${s.name} back ON on ${getTarget()}?`))
	) {
		warn("Aborted.");
		return;
	}
	await kvBulkDelete([s.key]);
	ok(
		`${capitalized(s.name)} switched on on ${getTarget()}. Every location within about a minute.`,
	);
}
