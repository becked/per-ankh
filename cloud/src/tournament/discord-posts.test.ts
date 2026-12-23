// How a Discord post is split into messages and what each one may ping, and
// when the next daily run is (discord-posts.ts). The jobs themselves are in
// test/integration/tournament/discord-posts.test.ts.

import { describe, expect, it } from "vitest";
import { MESSAGE_MAX, nextDailyRun, toMessages } from "./discord-posts";

type Post = Parameters<typeof toMessages>[0];
type Line = Post["lines"][number];

const line = (text: string, a?: string, b?: string): Line => ({
	text,
	// Only the two ids are read here.
	match: { slot_a_discord_id: a, slot_b_discord_id: b } as Line["match"],
});
const post = (lines: Line[]): Post => ({ lines, scheduledCount: lines.length });

describe("toMessages", () => {
	it("puts the role mention first and names exactly who is mentioned", () => {
		const [message, ...rest] = toMessages(
			post([
				{ text: "Header" },
				line("<@1> v <@2>", "1", "2"),
				line("<@1> v Named <@999>", "1"),
			]),
			"77",
		);
		expect(rest).toEqual([]);
		expect(message.content).toBe(
			"<@&77>\nHeader\n<@1> v <@2>\n<@1> v Named <@999>",
		);
		expect(message.allowed_mentions).toEqual({
			parse: [],
			roles: ["77"],
			users: ["1", "2"],
		});
	});

	it("splits a long post between lines, with the role in the first only", () => {
		const lines = Array.from({ length: 50 }, (_, i) =>
			line(`${i} ${"x".repeat(120)}`, String(100 + i)),
		);
		const messages = toMessages(post(lines), "77");
		expect(messages.length).toBeGreaterThan(1);
		expect(messages.every((m) => m.content.length <= MESSAGE_MAX)).toBe(true);
		expect(messages.map((m) => m.content).join("\n")).toBe(
			["<@&77>", ...lines.map((l) => l.text)].join("\n"),
		);
		expect(messages.map((m) => m.allowed_mentions.roles.length)).toEqual(
			messages.map((_, i) => (i === 0 ? 1 : 0)),
		);
		for (const m of messages) {
			expect(m.allowed_mentions.users).toEqual(
				m.lines.flatMap((l) => l.match?.slot_a_discord_id ?? []),
			);
		}
	});

	it("fills a message to the limit exactly, and cuts a line past it", () => {
		const fits = "x".repeat(MESSAGE_MAX - "<@&77>\n".length);
		expect(toMessages(post([line(fits)]), "77")).toHaveLength(1);
		expect(toMessages(post([line(`${fits}x`)]), "77")).toHaveLength(2);
		const [, long] = toMessages(post([line("x".repeat(3000))]), "77");
		expect(long.content).toHaveLength(MESSAGE_MAX);
	});
});

describe("nextDailyRun", () => {
	it("is later today, or tomorrow once today's has run", () => {
		const next = (iso: string) =>
			new Date(nextDailyRun(Date.parse(iso))).toISOString();
		expect(next("2026-08-31T05:00:00.000Z")).toBe("2026-08-31T05:07:00.000Z");
		expect(next("2026-08-31T05:07:00.000Z")).toBe("2026-09-01T05:07:00.000Z");
		expect(next("2026-08-31T23:45:00.000Z")).toBe("2026-09-01T05:07:00.000Z");
	});
});
