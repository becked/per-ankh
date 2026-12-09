// The game's random number generator, `RandomStruct` in Mohawk.SystemCore
// (Reference/Source/Base/SystemCore/Random.cs).

/**
 * `RandomStruct.Next` (`Random.cs:166`) on a generator built from `seed`: one
 * step of `NextSeed`, wrapping as C#'s ulong does, then `SeedToInt`, which
 * takes the bits above the low 16 modulo `range`. The constructor turns a
 * zero seed into `ulong.MaxValue`.
 */
export function gameRandomNext(seed: bigint, range: number): number {
	const s = seed === 0n ? (1n << 64n) - 1n : seed;
	const q = s / 127773n;
	const next = BigInt.asUintN(64, 16807n * (s - q * 127773n) - 2836n * q);
	return Number((next >> 16n) % BigInt(range));
}
