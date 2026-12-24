// The Discord bot token, for the admin commands that call Discord's API as
// the bot. It is a credential, so it is read from the process environment
// only, never from committed config.

import { err } from "../lib/format";

const BOT_TOKEN_ENV = "DISCORD_BOT_TOKEN";

// The token. When it is not set, prints how to set it, fails the command's
// exit code and returns null.
export function readBotToken(): string | null {
	const botToken = process.env[BOT_TOKEN_ENV];
	if (botToken) return botToken;
	err(
		`${BOT_TOKEN_ENV} is not set. Export the bot token of this ` +
			`environment's Discord application:\n` +
			`  export ${BOT_TOKEN_ENV}=…`,
	);
	process.exitCode = 1;
	return null;
}
