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

// When a match locks: the start of its earliest scheduled part. Infinity when
// none is scheduled, so it sorts last.
function lockInstant(match: MatchLike): number {
	return Math.min(
		...match.parts.map((p) =>
			p.scheduled_at === null ? Infinity : Date.parse(p.scheduled_at),
		),
	);
}

// Soonest lock first, then the unscheduled ones. A void pick counts as none:
// its matchup changed, so it has to be made again.
export function openPredictions<M extends MatchLike>(
	predictions: readonly PredictionLike[],
	matches: readonly M[],
): M[] {
	const open = new Set(
		predictions
			.filter(
				(p) =>
					p.can_pick && (p.my_pick === null || p.my_pick.outcome === "void"),
			)
			.map((p) => p.match_id),
	);
	return matches
		.filter((m) => open.has(m.match_id))
		.map((match) => ({ match, at: lockInstant(match) }))
		.sort((a, b) => {
			// Compared rather than subtracted: Infinity - Infinity is NaN.
			if (a.at !== b.at) return a.at < b.at ? -1 : 1;
			return 0;
		})
		.map(({ match }) => match);
}
