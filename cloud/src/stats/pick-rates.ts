// What the stats counted from per-seat rows share.

// Both players of a duel can upload the same game. This keeps each seat from
// one upload, the one with more turns, or the lower game_id when they are equal
// (the rule dedupeSeatRecords uses).
export function dedupeSeatRows<
	T extends {
		game_id: string;
		player_index: number;
		xml_game_id: string | null;
		total_turns: number;
	},
>(rows: readonly T[]): T[] {
	const seat = (r: T) => `${r.xml_game_id ?? r.game_id}|${r.player_index}`;
	const best = new Map<string, T>();
	for (const r of rows) {
		const held = best.get(seat(r));
		if (
			!held ||
			r.total_turns > held.total_turns ||
			(r.total_turns === held.total_turns && r.game_id < held.game_id)
		) {
			best.set(seat(r), r);
		}
	}
	return rows.filter((r) => best.get(seat(r))?.game_id === r.game_id);
}

// The number of independent choices that would give a rate the same standard
// error as these choices, where each group's choices are correlated. One person
// makes many of the choices and tends to make the same ones, so counting every
// choice as independent would make the 95% range too narrow.
export function effectiveChoices(
	rate: number,
	groups: ReadonlyArray<{ offered: number; taken: number }>,
): number {
	const offered = groups.reduce((n, g) => n + g.offered, 0);
	if (groups.length < 2) return offered;
	const squares = groups.reduce(
		(sum, g) => sum + (g.taken - rate * g.offered) ** 2,
		0,
	);
	const variance =
		(squares / offered ** 2) * (groups.length / (groups.length - 1));
	if (variance === 0) return offered;
	return Math.min(offered, (rate * (1 - rate)) / variance);
}
