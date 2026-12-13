// Local-only discovery for the walkthrough video: the site owner's game the
// shots walk, the saves the upload shot picks, and the tournament.
//
// Every call goes through the admin CLI's wrangler wrapper with the target
// pinned to `local` by the caller, so this reads the .wrangler dev state and
// never production.

import path from "node:path";

import { d1Query, r2Get, sqlStr } from "../admin/wrangler";
import { firstWithBlob, type GameRow } from "../ux-review/discover";

export interface OwnGame extends GameRow {
	game_name: string | null;
	total_turns: number;
}

const GAME_COLUMNS =
	"g.game_id AS game_id, g.user_id AS user_id, " +
	"g.game_name AS game_name, g.total_turns AS total_turns";

// The user's games with two human players in which the user took a seat,
// longest first. Momentum and the Military matchup both need two humans. A
// game uploaded on others' behalf, as a tournament admin does, has no
// user_nation, so the seat test keeps those out.
export async function ownDuels(userId: string): Promise<OwnGame[]> {
	return d1Query<OwnGame>(
		`SELECT ${GAME_COLUMNS} FROM games g ` +
			`WHERE g.user_id = ${sqlStr(userId)} AND g.user_nation IS NOT NULL ` +
			"AND (SELECT COUNT(*) FROM player_summaries p " +
			"WHERE p.game_id = g.game_id AND p.is_human = 1) = 2 " +
			"ORDER BY g.total_turns DESC;",
	);
}

export async function lookupGame(gameId: string): Promise<OwnGame> {
	const row = (
		await d1Query<OwnGame>(
			`SELECT ${GAME_COLUMNS} FROM games g ` +
				`WHERE g.game_id = ${sqlStr(gameId)};`,
		)
	)[0];
	if (!row) throw new Error(`No local game ${gameId} (for --game-id).`);
	return row;
}

// The game the shots walk: the longest of the owner's duels whose blob is in
// local R2. Longest rather than random, so a re-run records the same game.
export async function discoverOwnGame(duels: OwnGame[]): Promise<OwnGame> {
	const found = await firstWithBlob(duels, "game");
	if (!found) {
		throw new Error(
			`None of the owner's ${duels.length} two-player games has a blob in ` +
				"local R2. Upload one locally or pass --game-id.",
		);
	}
	return found;
}

// A file name for a save, from the game's name. The upload rows show it.
function saveFileName(game: OwnGame, taken: Set<string>): string {
	const stem = (game.game_name ?? game.game_id).replace(
		/[^\p{L}\p{N} _&.-]/gu,
		"_",
	);
	let name = `${stem}.zip`;
	for (let n = 2; taken.has(name); n++) name = `${stem} (${n}).zip`;
	taken.add(name);
	return name;
}

// Downloads up to `count` of the games' save ZIPs from local R2 into `dir`, in
// the order given, and returns their paths. A game whose save is not in
// local R2 is skipped.
export async function fetchSaves(
	games: OwnGame[],
	dir: string,
	count: number,
): Promise<string[]> {
	const files: string[] = [];
	const taken = new Set<string>();
	for (const game of games) {
		if (files.length === count) break;
		const dest = path.join(dir, saveFileName(game, taken));
		if (await r2Get(`saves/${game.game_id}.zip`, dest)) files.push(dest);
	}
	return files;
}

export interface TournamentRow {
	slug: string;
	name: string;
}

// The tournament the shot shows: the one `slug` names, or else the one in its
// championship or complete with the most matches that link a game. That
// leaves out a seeded fixture, whose matches link none, and it is the
// bracket with the most played matches to show.
export async function lookupTournament(
	slug: string | undefined,
): Promise<TournamentRow> {
	const where =
		slug != null
			? `t.slug = ${sqlStr(slug)}`
			: "t.status IN ('championship', 'complete')";
	const row = (
		await d1Query<TournamentRow>(
			"SELECT t.slug AS slug, t.name AS name FROM tournaments t " +
				"LEFT JOIN tournament_rounds r ON r.tournament_id = t.tournament_id " +
				"LEFT JOIN tournament_matches m ON m.round_id = r.round_id " +
				`WHERE ${where} GROUP BY t.tournament_id ` +
				"ORDER BY COUNT(m.game_id) DESC, t.created_at DESC LIMIT 1;",
		)
	)[0];
	if (!row) {
		throw new Error(
			slug != null
				? `No local tournament ${slug} (for --tournament).`
				: "No local tournament has reached its championship. " +
						"Pass --tournament.",
		);
	}
	return row;
}
