// The matches a viewer can still predict and hasn't. No `$lib` imports, so
// cloud's unit project can test it
// (cloud/src/tournament/open-predictions.test.ts).

interface PredictionLike {
	match_id: string;
	can_pick: boolean;
	my_pick: { outcome: string } | null;
}

interface MatchLike {
	match_id: string;
	parts: readonly { scheduled_at: string | null }[];
}

export interface OpenPredictions {
	count: number;
	// When the first of them locks, which is the start of its earliest
	// scheduled part. Null when none is scheduled.
	firstLockAt: string | null;
}

// A void pick counts as none: its matchup changed, so it has to be made again.
export function openPredictions(
	predictions: readonly PredictionLike[],
	matches: readonly MatchLike[],
): OpenPredictions {
	const open = new Set(
		predictions
			.filter(
				(p) =>
					p.can_pick && (p.my_pick === null || p.my_pick.outcome === "void"),
			)
			.map((p) => p.match_id),
	);
	const starts = matches
		.filter((m) => open.has(m.match_id))
		.flatMap((m) => m.parts.map((p) => p.scheduled_at))
		.filter((at) => at !== null)
		.sort((a, b) => Date.parse(a) - Date.parse(b));
	return { count: open.size, firstLockAt: starts[0] ?? null };
}
