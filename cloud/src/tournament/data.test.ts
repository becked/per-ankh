import { describe, expect, it } from "vitest";
import { inheritedMatchIdsBySlot, parseLinks, parseParts } from "./data";
import type { MatchRow, SlotRow, TournamentRow } from "./data";

// parseLinks only reads t.links; build a minimal row carrying just that column.
function rowWithLinks(links: string): TournamentRow {
	return { links } as TournamentRow;
}

// parseParts only reads m.parts; build a minimal match row carrying just that.
function rowWithParts(parts: string): MatchRow {
	return { parts } as MatchRow;
}

describe("parseLinks", () => {
	it("parses a well-formed array", () => {
		const row = rowWithLinks(
			JSON.stringify([
				{ label: "Map pics", url: "https://old-world-map-pics.com" },
				{ label: "Discord", url: "http://discord.gg/x" },
			]),
		);
		expect(parseLinks(row)).toEqual([
			{ label: "Map pics", url: "https://old-world-map-pics.com" },
			{ label: "Discord", url: "http://discord.gg/x" },
		]);
	});

	it("returns [] for the empty-array default", () => {
		expect(parseLinks(rowWithLinks("[]"))).toEqual([]);
	});

	it("returns [] on corrupt JSON", () => {
		expect(parseLinks(rowWithLinks("{not json"))).toEqual([]);
	});

	it("returns [] when the JSON isn't an array", () => {
		expect(
			parseLinks(rowWithLinks('{"label":"x","url":"https://a.com"}')),
		).toEqual([]);
	});

	it("skips malformed entries (missing/non-string fields)", () => {
		const row = rowWithLinks(
			JSON.stringify([
				{ label: "ok", url: "https://ok.com" },
				{ label: "no url" },
				{ url: "https://no-label.com" },
				{ label: 5, url: "https://bad-label-type.com" },
				null,
				"string entry",
			]),
		);
		expect(parseLinks(row)).toEqual([{ label: "ok", url: "https://ok.com" }]);
	});

	it("drops entries whose url isn't http(s) — defense-in-depth", () => {
		const row = rowWithLinks(
			JSON.stringify([
				{ label: "safe", url: "https://safe.com" },
				// eslint-disable-next-line no-script-url
				{ label: "xss", url: "javascript:alert(1)" },
				{ label: "data", url: "data:text/html,<script>1</script>" },
				{ label: "not a url", url: "not a url at all" },
			]),
		);
		expect(parseLinks(row)).toEqual([
			{ label: "safe", url: "https://safe.com" },
		]);
	});
});

describe("parseParts", () => {
	it("parses a well-formed parts array with casters and streams", () => {
		const row = rowWithParts(
			JSON.stringify([
				{
					id: "p1",
					scheduled_at: "2026-06-15T14:30:00.000Z",
					casters: [
						{ user_id: null, name: "Bob" },
						{ user_id: "u".repeat(21), name: "handle" },
					],
					streams: [
						{ url: "https://youtube.com/watch?v=a", label: "POV" },
						{ url: "https://twitch.tv/x", label: null },
					],
				},
				{
					id: "p2",
					scheduled_at: null,
					casters: [],
					streams: [],
				},
			]),
		);
		expect(parseParts(row)).toEqual([
			{
				id: "p1",
				scheduled_at: "2026-06-15T14:30:00.000Z",
				casters: [
					{ user_id: null, name: "Bob" },
					{ user_id: "u".repeat(21), name: "handle" },
				],
				streams: [
					{ url: "https://youtube.com/watch?v=a", label: "POV" },
					{ url: "https://twitch.tv/x", label: null },
				],
			},
			{
				id: "p2",
				scheduled_at: null,
				casters: [],
				streams: [],
			},
		]);
	});

	it("drops empty caster entries (neither user_id nor name)", () => {
		const row = rowWithParts(
			JSON.stringify([
				{
					id: "p1",
					casters: [
						{ user_id: null, name: null }, // empty → dropped
						{ user_id: null, name: "Keeper" },
						"nope", // non-object → dropped
					],
					streams: [],
				},
			]),
		);
		expect(parseParts(row)[0].casters).toEqual([
			{ user_id: null, name: "Keeper" },
		]);
	});

	it("returns [] for the empty-array default and on corruption", () => {
		expect(parseParts(rowWithParts("[]"))).toEqual([]);
		expect(parseParts(rowWithParts("{not json"))).toEqual([]);
		expect(parseParts(rowWithParts('{"id":"p1"}'))).toEqual([]);
	});

	it("skips entries without a string id and coerces bad fields to null", () => {
		const row = rowWithParts(
			JSON.stringify([
				{ scheduled_at: "x", streams: [] }, // no id → dropped
				{ id: 5, streams: [] }, // non-string id → dropped
				{ id: "ok", scheduled_at: 123, casters: "nope", streams: "nope" },
			]),
		);
		expect(parseParts(row)).toEqual([
			{
				id: "ok",
				scheduled_at: null,
				casters: [],
				streams: [],
			},
		]);
	});

	it("drops streams whose url isn't http(s) — defense-in-depth", () => {
		const row = rowWithParts(
			JSON.stringify([
				{
					id: "p1",
					streams: [
						{ url: "https://safe.com", label: null },
						// eslint-disable-next-line no-script-url
						{ url: "javascript:alert(1)", label: "xss" },
						{ url: "data:text/html,x", label: null },
						{ label: "no url" },
					],
				},
			]),
		);
		expect(parseParts(row)[0].streams).toEqual([
			{ url: "https://safe.com", label: null },
		]);
	});
});

describe("inheritedMatchIdsBySlot", () => {
	// Only the identity columns are read.
	function seat(
		slot_id: string,
		user_id: string | null,
		discord_username: string,
	): SlotRow {
		return { slot_id, user_id, discord_username } as SlotRow;
	}
	function played(
		match_id: string,
		a: [string, string | null, string | null],
		b: [string, string | null, string | null] | null,
		status: MatchRow["status"] = "complete",
	): MatchRow {
		return {
			match_id,
			status,
			slot_a_id: a[0],
			slot_a_user_id: a[1],
			slot_a_username: a[2],
			slot_b_id: b?.[0] ?? null,
			slot_b_user_id: b?.[1] ?? null,
			slot_b_username: b?.[2] ?? null,
		} as MatchRow;
	}

	it("marks games the seat's earlier occupant played", () => {
		const slots = [seat("S1", "u-sub", "sub"), seat("S2", "u2", "two")];
		const matches = [
			played("m1", ["S1", "u-old", "old"], ["S2", "u2", "two"]),
			played("m2", ["S2", "u2", "two"], ["S1", "u-sub", "sub"]),
		];
		const out = inheritedMatchIdsBySlot(slots, matches);
		expect([...(out.get("S1") ?? [])]).toEqual(["m1"]);
		expect(out.has("S2")).toBe(false);
	});

	it("compares handles when the sub hasn't claimed the seat yet", () => {
		const slots = [seat("S1", null, "sub")];
		const matches = [
			played("m1", ["S1", "u-old", "old"], null, "bye"),
			played("m2", ["S1", null, "sub"], null, "bye"),
		];
		expect([
			...(inheritedMatchIdsBySlot(slots, matches).get("S1") ?? []),
		]).toEqual(["m1"]);
	});

	it("treats pending and unsnapshotted games as the occupant's own", () => {
		const slots = [seat("S1", "u-sub", "sub")];
		const matches = [
			played("m1", ["S1", "u-old", "old"], null, "pending"),
			played("m2", ["S1", null, null], null),
		];
		expect(inheritedMatchIdsBySlot(slots, matches).size).toBe(0);
	});
});
