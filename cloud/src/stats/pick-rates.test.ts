import { describe, expect, it } from "vitest";
import { dedupeSeatRows, effectiveChoices } from "./pick-rates";

function row(over: Partial<Parameters<typeof dedupeSeatRows>[0][number]> = {}) {
	return {
		game_id: "g1",
		player_index: 0,
		xml_game_id: null,
		total_turns: 80,
		...over,
	};
}

describe("dedupeSeatRows", () => {
	it("keeps a seat's rows from the upload with more turns", () => {
		const short = [
			row({ xml_game_id: "x", total_turns: 60 }),
			row({ xml_game_id: "x", total_turns: 60 }),
		];
		const long = [
			row({ xml_game_id: "x", game_id: "g2" }),
			row({ xml_game_id: "x", game_id: "g2" }),
		];
		expect(dedupeSeatRows([...short, ...long])).toEqual(long);
		expect(dedupeSeatRows([...long, ...short])).toEqual(long);
	});

	it("keeps both seats, and the lower game id when the turns are equal", () => {
		const rows = [
			row({ xml_game_id: "x", game_id: "g2" }),
			row({ xml_game_id: "x", game_id: "g1" }),
			row({ xml_game_id: "x", game_id: "g1", player_index: 1 }),
		];
		expect(dedupeSeatRows(rows)).toEqual(rows.slice(1));
	});

	it("keeps games that have no id of their own apart", () => {
		const rows = [row(), row({ game_id: "g2" })];
		expect(dedupeSeatRows(rows)).toEqual(rows);
	});
});

describe("effectiveChoices", () => {
	it("counts fewer choices when each person always chooses the same way", () => {
		const half = (taken: number[]) =>
			effectiveChoices(
				0.5,
				taken.map((t) => ({ offered: 4, taken: t })),
			);
		expect(half([4, 0, 4, 0])).toBeLessThan(4);
		expect(half([2, 2, 2, 2])).toBe(16);
	});

	it("never counts more choices than were made", () => {
		expect(effectiveChoices(0.5, [{ offered: 7, taken: 3 }])).toBe(7);
		expect(
			effectiveChoices(0, [
				{ offered: 3, taken: 0 },
				{ offered: 3, taken: 0 },
			]),
		).toBe(6);
	});
});
