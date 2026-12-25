// Which match is a player's next one. No `$lib` imports, so cloud's unit
// project can test it (cloud/src/tournament/next-match.test.ts).

interface NextMatchLike {
	status: "pending" | "complete" | "forfeit" | "bye";
	slot_a_id: string;
	slot_b_id: string | null;
	match_number: number | null;
}

// The viewer's pending match that comes first, or null when they have none.
//
// `candidates` holds the tournament's matches and its synthesized championship
// placeholders (synthesizeChampionshipPlaceholders), so an advanced player
// still sees the seat they're waiting on.
//
// `slotUserIds` is buildSlotMaps' live slot→user map, which covers the Swiss
// and the championship seats. `viewer_slot` on the tournament payload can't
// serve here: it is the Swiss slot only, and the championship transition mints
// a new slot_id per seat.
//
// `instantOf` is matchSortInstant, passed in because it reads the shared
// reactive clock. An unscheduled match has no instant and sorts last. Ties
// break on match_number: a reinstated player can have a catch-up game
// alongside their round match.
export function pickNextMatch<M extends NextMatchLike>(
	candidates: readonly M[],
	slotUserIds: Record<string, string | null>,
	userId: string | null,
	instantOf: (match: M) => string | null,
): M | null {
	if (userId === null) return null;
	const isMine = (slotId: string | null): boolean =>
		slotId !== null && slotUserIds[slotId] === userId;
	const mine = candidates
		.filter(
			(m) =>
				m.status === "pending" && (isMine(m.slot_a_id) || isMine(m.slot_b_id)),
		)
		.map((match) => {
			const iso = instantOf(match);
			return {
				match,
				at: iso ? Date.parse(iso) : Infinity,
				number: match.match_number ?? Infinity,
			};
		});
	mine.sort((a, b) => {
		// Compared rather than subtracted: both keys can be Infinity, and
		// Infinity - Infinity is NaN.
		if (a.at !== b.at) return a.at < b.at ? -1 : 1;
		if (a.number !== b.number) return a.number < b.number ? -1 : 1;
		return 0;
	});
	return mine[0]?.match ?? null;
}
