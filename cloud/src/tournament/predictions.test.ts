import { describe, expect, it } from "vitest";
import type { MatchPart } from "./data";
import {
	championshipRoundCount,
	compareTallies,
	isPredictionLocked,
	lockAfterRevert,
	lockAfterScheduleEdit,
	lockAfterSubstitution,
	roundPoints,
} from "./predictions";

const NOW = Date.parse("2026-12-10T12:00:00.000Z");
const EARLIER = "2026-12-09T12:00:00.000Z";
const LATER = "2026-12-11T12:00:00.000Z";
const LATEST = "2026-12-12T12:00:00.000Z";

function parts(...times: (string | null)[]): MatchPart[] {
	return times.map((scheduled_at, i) => ({
		id: `p${i}`,
		scheduled_at,
		casters: [],
		streams: [],
	}));
}

describe("roundPoints", () => {
	it("counts back from the Final: 1/2/4/8/16 in a 32-seat bracket", () => {
		expect([1, 2, 3, 4, 5].map((r) => roundPoints(r, 5))).toEqual([
			1, 2, 4, 8, 16,
		]);
	});

	it("gives a smaller bracket fewer rounds, not cheaper ones", () => {
		expect([1, 2].map((r) => roundPoints(r, 2))).toEqual([8, 16]);
	});
});

describe("championshipRoundCount", () => {
	it("is log2 of the bracket, byes included in round 1", () => {
		// 31 qualifiers: 15 matches and one bye make 16 round-1 rows.
		expect(championshipRoundCount(16)).toBe(5);
		expect(championshipRoundCount(2)).toBe(2);
		expect(championshipRoundCount(0)).toBe(0);
	});
});

describe("isPredictionLocked", () => {
	it("closes a decided match whatever its lock time", () => {
		expect(
			isPredictionLocked({ status: "complete", prediction_lock_at: null }, NOW),
		).toBe(true);
	});

	it("keeps a pending match open until its lock time passes", () => {
		const pending = (prediction_lock_at: string | null) =>
			isPredictionLocked({ status: "pending", prediction_lock_at }, NOW);
		expect(pending(null)).toBe(false);
		expect(pending(LATER)).toBe(false);
		expect(pending(EARLIER)).toBe(true);
	});
});

describe("lock writers", () => {
	it("a schedule edit sets the earliest sitting while the lock is still ahead", () => {
		expect(lockAfterScheduleEdit(null, parts(LATEST, LATER, null), NOW)).toBe(
			LATER,
		);
		expect(lockAfterScheduleEdit(LATER, parts(LATEST), NOW)).toBe(LATEST);
		expect(lockAfterScheduleEdit(LATER, parts(), NOW)).toBeNull();
	});

	it("a schedule edit never moves a lock that has passed", () => {
		expect(lockAfterScheduleEdit(EARLIER, parts(LATEST), NOW)).toBe(EARLIER);
		expect(lockAfterScheduleEdit(EARLIER, parts(), NOW)).toBe(EARLIER);
	});

	it("a substitution reopens until the next sitting that hasn't started", () => {
		expect(lockAfterSubstitution(parts(EARLIER, LATEST, LATER), NOW)).toBe(
			LATER,
		);
		expect(lockAfterSubstitution(parts(EARLIER), NOW)).toBeNull();
	});

	it("a revert closes the match now, or keeps an earlier lock", () => {
		expect(lockAfterRevert(null, NOW)).toBe(new Date(NOW).toISOString());
		expect(lockAfterRevert(LATER, NOW)).toBe(new Date(NOW).toISOString());
		expect(lockAfterRevert(EARLIER, NOW)).toBe(EARLIER);
	});
});

describe("compareTallies", () => {
	const tally = (points: number, champion: boolean, byRound: number[]) => ({
		points,
		correct: 0,
		champion,
		byRound,
	});

	it("ranks by points, then a correct champion, then later-round points", () => {
		const rows = [
			tally(20, false, [0, 4, 16]),
			tally(24, false, []),
			tally(20, true, [0, 4]),
			tally(20, false, [0, 12, 8]),
		];
		expect(rows.sort(compareTallies)).toEqual([
			tally(24, false, []),
			tally(20, true, [0, 4]),
			tally(20, false, [0, 4, 16]),
			tally(20, false, [0, 12, 8]),
		]);
	});
});
