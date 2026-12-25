import { describe, expect, it } from "vitest";
import { pickNextMatch } from "../../../src/lib/tournament/next-match";

interface M {
	id: string;
	status: "pending" | "complete" | "forfeit" | "bye";
	slot_a_id: string;
	slot_b_id: string | null;
	match_number: number | null;
	at: string | null;
}

const match = (id: string, over: Partial<M> = {}): M => ({
	id,
	status: "pending",
	slot_a_id: "mine",
	slot_b_id: "theirs",
	match_number: 1,
	at: null,
	...over,
});

const USERS = { mine: "me", champ: "me", theirs: "them", open: null };
const pick = (matches: M[], userId: string | null = "me") =>
	pickNextMatch(matches, USERS, userId, (m) => m.at)?.id ?? null;

describe("pickNextMatch", () => {
	it("is null signed out, and for someone with no pending match", () => {
		expect(pick([match("a")], null)).toBeNull();
		expect(pick([match("a")], "stranger")).toBeNull();
		expect(pick([match("a", { status: "complete" })])).toBeNull();
	});

	it("finds the viewer on either side, in any of their slots", () => {
		expect(
			pick([match("a", { slot_a_id: "theirs", slot_b_id: "champ" })]),
		).toBe("a");
	});

	it("takes the soonest scheduled match before an unscheduled one", () => {
		expect(
			pick([
				match("unscheduled"),
				match("later", { at: "2026-06-02T00:00:00Z" }),
				match("sooner", { at: "2026-06-01T00:00:00Z" }),
			]),
		).toBe("sooner");
	});

	it("breaks a tie on match number, unnumbered last", () => {
		expect(
			pick([
				match("none", { match_number: null }),
				match("nine", { match_number: 9 }),
				match("four", { match_number: 4 }),
			]),
		).toBe("four");
	});

	it("takes a placeholder whose other side is undecided", () => {
		expect(
			pick([
				match("p", { slot_a_id: "", slot_b_id: "champ", match_number: null }),
			]),
		).toBe("p");
	});
});
