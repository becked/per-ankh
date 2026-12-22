// `./per-ankh admin discord-commands` — register the Discord bot's slash
// commands on the environment's server (issue #520).
//
// It overwrites the server's whole command list with GUILD_COMMANDS
// (cloud/src/discord/commands.ts), so a command removed there is removed from
// the server. They are guild commands: they appear in that one server and
// never in DMs. Run it once per environment after the Worker that answers the
// commands is deployed, and again whenever the list changes.
//
// Inputs, by the split guild-check.ts documents: the application id and the
// guild id are committed config, read per target out of the environment
// table; the bot token is a credential, read from the process environment
// only.

import { DISCORD_API } from "../../../cloud/src/discord-guild";
import { GUILD_COMMANDS } from "../../../cloud/src/discord/commands";
import { type CommandOpts, printJson } from "../../lib/cli";
import { err, ok } from "../../lib/format";
import { cloudEnv, isLocal } from "../wrangler";

const BOT_TOKEN_ENV = "DISCORD_BOT_TOKEN";

export async function run(_args: string[], opts: CommandOpts): Promise<void> {
	// `--local` resolves to the prod entry of the environment table, and
	// Discord cannot reach a local Worker to deliver a command anyway.
	if (isLocal()) {
		err(
			"discord-commands has no local target. Use --staging, or no flag for prod.",
		);
		process.exitCode = 1;
		return;
	}
	const botToken = process.env[BOT_TOKEN_ENV];
	if (!botToken) {
		err(
			`${BOT_TOKEN_ENV} is not set. Export the bot token of this ` +
				`environment's Discord application:\n` +
				`  export ${BOT_TOKEN_ENV}=…`,
		);
		process.exitCode = 1;
		return;
	}
	const { discordApplicationId, discordGuildId } = cloudEnv();

	const res = await fetch(
		`${DISCORD_API}/applications/${discordApplicationId}/guilds/${discordGuildId}/commands`,
		{
			method: "PUT",
			headers: {
				Authorization: `Bot ${botToken}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify(GUILD_COMMANDS),
		},
	);
	if (!res.ok) {
		throw new Error(
			`Discord answered ${res.status} to the command registration: ${await res.text()}`,
		);
	}
	const registered = (await res.json()) as { name: string }[];
	const names = registered.map((c) => `/${c.name}`);
	if (opts.json) {
		printJson({ guild_id: discordGuildId, commands: names });
		return;
	}
	ok(`Registered ${names.join(", ")} on guild ${discordGuildId}`);
}
