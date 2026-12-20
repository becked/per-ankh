// The order a game card lists its players in: the uploader first, then by
// player_index. A card's charts take their series colours from this order, so
// one game is drawn in the same colours wherever a card shows it.
export function cardPlayerOrder<
	P extends { is_uploader: boolean; player_index: number },
>(players: readonly P[]): P[] {
	return [...players].sort((a, b) => {
		if (a.is_uploader !== b.is_uploader) return a.is_uploader ? -1 : 1;
		return a.player_index - b.player_index;
	});
}
