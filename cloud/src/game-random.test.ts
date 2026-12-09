// The port of the game's `RandomStruct.Next`, which lives in the SvelteKit
// tree at src/lib/utils/game-random.ts. The test is here because the frontend
// has no test runner (see free-specialists.test.ts).
//
// The expected picks come from the game's own Random.cs
// (Reference/Source/Base/SystemCore), compiled and run under .NET. Ranges run
// from 1 to 8 because a road's water run holds at most 8 tiles.
import { describe, expect, it } from "vitest";
import { gameRandomNext } from "../../src/lib/utils/game-random";

// [seed, picks for ranges 1 to 8]
const CSHARP_PICKS: [string, number[]][] = [
	// The constructor turns 0 into ulong.MaxValue, the last row of this group.
	["0", [0, 1, 0, 1, 3, 3, 6, 5]],
	["127772", [0, 1, 1, 3, 2, 1, 0, 7]],
	// The step goes below zero and wraps.
	["127773", [0, 1, 0, 3, 0, 3, 0, 7]],
	["9223372036854775807", [0, 0, 1, 2, 3, 4, 0, 6]],
	["9223372036854775808", [0, 1, 2, 3, 4, 5, 1, 7]],
	["18446744073709551615", [0, 1, 0, 1, 3, 3, 6, 5]],
	// InitSeed values from saves in test-data/saves/.
	["76810631069487795", [0, 1, 2, 3, 1, 5, 1, 3]],
	["9585184995739907425", [0, 1, 0, 1, 1, 3, 1, 1]],
	["10657156386165023548", [0, 0, 2, 0, 3, 2, 6, 4]],
	["15436951268772430770", [0, 1, 1, 3, 4, 1, 2, 3]],
];

describe("gameRandomNext", () => {
	it.each(CSHARP_PICKS)(
		"matches RandomStruct.Next for seed %s",
		(seed, picks) => {
			const got = picks.map((_, i) => gameRandomNext(BigInt(seed), i + 1));
			expect(got).toEqual(picks);
		},
	);
});
