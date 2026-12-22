// The Discord application's slash commands (issue #520).
//
// `./per-ankh admin discord-commands` registers this list on the
// environment's server, and the interactions route (interactions.ts) answers
// each command by its name.

import { ASK_QUESTION_MAX } from "../../../src/lib/query/limits";

// Discord's ApplicationCommandType and ApplicationCommandOptionType.
const CHAT_INPUT = 1;
const STRING_OPTION = 3;

export const ASK_COMMAND_NAME = "ask";
export const ASK_QUESTION_OPTION = "question";

// The whole list. Registering it overwrites the server's commands, so a
// command removed here is removed there.
export const GUILD_COMMANDS = [
	{
		type: CHAT_INPUT,
		name: ASK_COMMAND_NAME,
		description: "Ask a stats question about Old World games on Per-Ankh",
		options: [
			{
				type: STRING_OPTION,
				name: ASK_QUESTION_OPTION,
				description: "Your question",
				required: true,
				max_length: ASK_QUESTION_MAX,
			},
		],
	},
] as const;
