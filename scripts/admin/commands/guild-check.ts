// `./per-ankh admin guild-check` — count the existing users who are not members
// of the Old World Discord server (issue #486).
//
// Run once before the sign-in gate is switched on in an environment, so the
// number of users who will be refused at their next sign-in is known. It asks
// Discord the same question the Worker's callback asks, through the same
// lookup (cloud/src/discord-guild.ts), for every row in `users`.
//
// It prints counts only. Which users are not members is other people's
// identity, and the count is what the rollout decision needs.
//
// Inputs, by the split purge.ts documents: the guild id is committed config,
// read per target out of the environment table; the bot token is a credential,
// read from the process environment (and from cloud/.dev.vars on --local).
// Nothing here needs the Worker to hold the token, so the count can be taken
// before the secret is set and the gate goes live.

import { err, info, warn } from "../../lib/format";
import { type CommandOpts, printJson } from "../../lib/cli";
import { DEV_VARS_PATH, readDotVars } from "../../lib/dotvars";
import { getEnv } from "../../lib/environments";
import { d1Query, getTarget, isLocal } from "../wrangler";
// cloud/ is a CJS package while scripts/ runs as ESM, so named exports surface
// only through the default-interop object (as in ./channels.ts).
import discordGuild from "../../../cloud/src/discord-guild";
import type {
	GuildGateConfig,
	GuildMembership,
} from "../../../cloud/src/discord-guild";
const { lookupGuildMembership } = discordGuild;

const BOT_TOKEN_ENV = "DISCORD_BOT_TOKEN";

// The member route allows 5 requests per second per guild (issue #486). Four
// leaves room for a sign-in arriving while this runs.
const REQUEST_INTERVAL_MS = 250;
const MAX_RATE_LIMIT_RETRIES = 3;

function resolveBotToken(): string | null {
	const fromEnv = process.env[BOT_TOKEN_ENV];
	if (fromEnv) return fromEnv;
	// Local only, for the reason resolveAdminCliToken (worker-sweep.ts) gives.
	if (isLocal()) {
		const fromDotVars = readDotVars(DEV_VARS_PATH)[BOT_TOKEN_ENV];
		if (fromDotVars) return fromDotVars;
	}
	return null;
}

function sleep(ms: number): Promise<void> {
	return new Promise((r) => setTimeout(r, ms));
}

async function lookupWithRetry(
	config: GuildGateConfig,
	discordId: string,
): Promise<GuildMembership> {
	let result = await lookupGuildMembership(config, discordId);
	for (
		let attempt = 0;
		attempt < MAX_RATE_LIMIT_RETRIES &&
		result.kind === "failed" &&
		result.status === 429;
		attempt++
	) {
		await sleep(((result.retryAfterSeconds ?? 1) + 0.1) * 1000);
		result = await lookupGuildMembership(config, discordId);
	}
	return result;
}

interface Tally {
	users: number;
	members: number;
	not_members: number;
	// Lookups that did not answer, keyed by "<status>/<code>".
	failed: Record<string, number>;
}

export async function run(_args: string[], opts: CommandOpts): Promise<void> {
	const botToken = resolveBotToken();
	if (!botToken) {
		err(
			`${BOT_TOKEN_ENV} is not set. Export the bot token of this ` +
				`environment's Discord application:\n` +
				`  export ${BOT_TOKEN_ENV}=…` +
				(isLocal() ? `\n  or put it in cloud/.dev.vars.` : ""),
		);
		process.exitCode = 1;
		return;
	}
	const config: GuildGateConfig = {
		guildId: getEnv(getTarget() === "staging" ? "staging" : "prod")
			.discordGuildId,
		botToken,
	};

	const rows = await d1Query<{ discord_id: string }>(
		"SELECT discord_id FROM users",
	);
	if (!opts.json) {
		info(
			`Checking ${rows.length} users against guild ${config.guildId} ` +
				`(about ${Math.ceil((rows.length * REQUEST_INTERVAL_MS) / 1000)}s)...`,
		);
	}

	const tally: Tally = {
		users: rows.length,
		members: 0,
		not_members: 0,
		failed: {},
	};
	for (const [i, row] of rows.entries()) {
		if (i > 0) await sleep(REQUEST_INTERVAL_MS);
		const result = await lookupWithRetry(config, row.discord_id);
		if (result.kind === "member") tally.members++;
		else if (result.kind === "not_member") tally.not_members++;
		else {
			const key = `${result.status}/${result.code ?? "-"}`;
			tally.failed[key] = (tally.failed[key] ?? 0) + 1;
		}
	}

	if (opts.json) {
		printJson(tally);
		return;
	}
	const failedTotal = Object.values(tally.failed).reduce((a, b) => a + b, 0);
	process.stdout.write(`\n  Users:        ${tally.users}\n`);
	process.stdout.write(`  Members:      ${tally.members}\n`);
	process.stdout.write(`  Not members:  ${tally.not_members}\n`);
	process.stdout.write(`  Not checked:  ${failedTotal}\n`);
	if (failedTotal > 0) {
		for (const [key, n] of Object.entries(tally.failed)) {
			process.stdout.write(`    ${key.padEnd(10)} ${n}\n`);
		}
		warn(
			"Status/code pairs: 404/10004 means the bot is not in the server, " +
				"404/10013 an id that is not a real Discord user, 401 a wrong token.",
		);
	}
}
