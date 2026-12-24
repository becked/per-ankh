// Tests for the text of the tournament's Discord posts, which lives in the
// SvelteKit tree at src/lib/tournament/sesh.ts. The matches page's copy buttons
// and the Discord bot both send it. The frontend has no test runner, so the
// test is here, the same reach championship-layout.test.ts makes.

import { describe, expect, it } from "vitest";
import {
	needsCastersPost,
	seshPostText,
	upcomingPost,
	type SeshMatch,
} from "../../../src/lib/tournament/sesh";

const NOW = Date.parse("2026-08-01T12:00:00.000Z");
const HOUR = 60 * 60 * 1000;
const at = (hours: number) => new Date(NOW + hours * HOUR).toISOString();
const stamp = (hours: number) => {
	const unix = (NOW + hours * HOUR) / 1000;
	return `<t:${unix}:F> (<t:${unix}:R>)`;
};

const LABELS = { s1: "Ada", s2: "Bo", s3: "Cy" };

type Part = SeshMatch["parts"][number];
const part = (hours: number | null, over: Partial<Part> = {}): Part => ({
	scheduled_at: hours === null ? null : at(hours),
	casters: [],
	streams: [],
	...over,
});
const match = (
	n: number,
	parts: Part[],
	over: Partial<SeshMatch> = {},
): SeshMatch => ({
	status: "pending",
	match_number: n,
	slot_a_id: "s1",
	slot_b_id: "s2",
	slot_a_display_name: null,
	slot_b_display_name: null,
	slot_a_discord_id: "11",
	slot_b_discord_id: "22",
	parts,
	...over,
});

const upcoming = (matches: SeshMatch[]) =>
	seshPostText(upcomingPost(matches, LABELS, NOW));
const needsCasters = (matches: SeshMatch[]) =>
	seshPostText(needsCastersPost(matches, LABELS, NOW));

describe("upcomingPost", () => {
	it("lists parts soonest first, each with its caster tag", () => {
		const cast = part(2, {
			casters: [
				{ name: "zed", display_name: "Zed" },
				{ name: "typed", display_name: null },
			],
			streams: [{ url: "https://twitch.tv/z" }, { url: "https://youtu.be/y" }],
		});
		expect(upcoming([match(12, [part(5), part(30)]), match(3, [cast])])).toBe(
			[
				"Upcoming matches",
				"",
				`Match 003 - <@11> v <@22> - ${stamp(2)} [cast by Zed with typed] <https://twitch.tv/z> <https://youtu.be/y>`,
				`Match 012 (Part 1) - <@11> v <@22> - ${stamp(5)} [needs a caster]`,
				`Match 012 (Part 2) - <@11> v <@22> - ${stamp(30)} [needs a caster]`,
			].join("\n"),
		);
	});

	it("names an unclaimed slot, and falls back to ? with no name", () => {
		const m = match(1, [part(1)], { slot_a_discord_id: null });
		expect(upcoming([m])).toContain("- Ada v <@22> -");
		const nameless = { ...m, slot_a_id: "s9" };
		expect(upcoming([nameless])).toContain("- ? v <@22> -");
	});

	it("lists the matches that owe a time", () => {
		const text = upcoming([
			match(6, [part(-1)]), // plausibly live
			match(5, [part(-30)]), // aged out, so owes part 2
			match(4, [part(-30), part(null)]), // open second part
			match(3, [part(null)]), // open only part
			match(2, []), // never scheduled
			match(1, [], { slot_b_id: null, status: "bye" }),
			match(7, [], { status: "complete" }),
		]);
		expect(text).toBe(
			[
				"Upcoming matches",
				"",
				"(none scheduled)",
				"",
				"To be scheduled",
				"",
				"Match 002 - <@11> v <@22>",
				"Match 003 - <@11> v <@22>",
				"Match 004 (Part 2) - <@11> v <@22>",
				"Match 005 (Part 2) - <@11> v <@22>",
			].join("\n"),
		);
	});

	it("counts only the scheduled parts", () => {
		expect(upcomingPost([match(1, [])], LABELS, NOW).scheduledCount).toBe(0);
		expect(
			upcomingPost([match(1, [part(1)]), match(2, [])], LABELS, NOW)
				.scheduledCount,
		).toBe(1);
	});
});

describe("needsCastersPost", () => {
	it("lists casterless parts, with the Cast tab's 2-hour grace", () => {
		const covered = part(1, { casters: [{ name: "z", display_name: null }] });
		expect(
			needsCasters([
				match(1, [part(-1)]),
				match(2, [part(-3)]),
				match(3, [covered]),
				match(4, [part(4)]),
			]),
		).toBe(
			[
				"Matches needing casters",
				"",
				`Match 001 - <@11> v <@22> - ${stamp(-1)}`,
				`Match 004 - <@11> v <@22> - ${stamp(4)}`,
			].join("\n"),
		);
	});

	it("says so when every match is covered", () => {
		expect(needsCasters([])).toBe(
			"Matches needing casters\n\n(none — all covered)",
		);
	});
});
