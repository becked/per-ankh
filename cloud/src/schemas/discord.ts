// Valibot schema for a Discord interaction (POST /v1/discord/interactions).
//
// Only the fields the Worker reads. Discord adds fields over time, and an
// object schema ignores the ones it does not name.

import * as v from "valibot";

export const InteractionSchema = v.object({
	// Discord's InteractionType: 1 is PING, 2 is APPLICATION_COMMAND, 3 is
	// MESSAGE_COMPONENT, a click on a button the bot sent.
	type: v.number(),
	// The token the reply is edited with.
	token: v.optional(v.string()),
	// Absent in a DM.
	guild_id: v.optional(v.string()),
	// The invoking user, in a guild.
	member: v.optional(v.object({ user: v.object({ id: v.string() }) })),
	data: v.optional(
		v.object({
			// The command's name. A click has none.
			name: v.optional(v.string()),
			// The clicked button's id. A command has none.
			custom_id: v.optional(v.string()),
			// The invoked subcommand, whose own options carry the values.
			options: v.optional(
				v.array(
					v.object({
						name: v.string(),
						options: v.optional(
							v.array(v.object({ name: v.string(), value: v.unknown() })),
						),
					}),
				),
			),
		}),
	),
	// The message a clicked button is on, down to a section's text and button
	// (unsupportedMessage, discord/ask-reply.ts).
	message: v.optional(
		v.object({
			components: v.optional(
				v.array(
					v.object({
						components: v.optional(
							v.array(
								v.object({
									components: v.optional(
										v.array(v.object({ content: v.optional(v.string()) })),
									),
									accessory: v.optional(
										v.object({ custom_id: v.optional(v.string()) }),
									),
								}),
							),
						),
					}),
				),
			),
		}),
	),
});

export type Interaction = v.InferOutput<typeof InteractionSchema>;
