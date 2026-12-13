// Local-only discovery for the walkthrough video: the site owner's game the
// shots walk, the saves the upload shot picks, and the tournament.
//
// Every call goes through the admin CLI's wrangler wrapper with the target
// pinned to `local` by the caller, so this reads the .wrangler dev state and
// never production.

import path from "node:path";

import { COMPOSITION_GAME_IDS_SQL } from "../../cloud/src/games-scope";
import { d1Query, r2Get, sqlStr } from "../admin/wrangler";
import { firstWithBlob, type GameRow } from "../ux-review/discover";

export interface OwnGame extends GameRow {
	game_name: string | null;
	total_turns: number;
}

const GAME_COLUMNS =
	"g.game_id AS game_id, g.user_id AS user_id, " +
	"g.game_name AS game_name, g.total_turns AS total_turns";

// The user's duels in which the user took a seat, longest first. A duel is
// two players, both human (COMPOSITION_GAME_IDS_SQL.duel). Momentum needs
// two humans, and the Military matchup and the rail under its chart need
// exactly two players, so a game with two humans and some AI is left out. A
// game uploaded on others' behalf, as a tournament admin does, has no
// user_nation, so the seat test keeps those out.
export async function ownDuels(userId: string): Promise<OwnGame[]> {
	return d1Query<OwnGame>(
		`SELECT ${GAME_COLUMNS} FROM games g ` +
			`WHERE g.user_id = ${sqlStr(userId)} AND g.user_nation IS NOT NULL ` +
			`AND g.game_id IN (${COMPOSITION_GAME_IDS_SQL.duel}) ` +
			"ORDER BY g.total_turns DESC;",
	);
}

// The game `--game-id` names, which has to be a duel for the reasons
// ownDuels gives.
export async function lookupGame(gameId: string): Promise<OwnGame> {
	const row = (
		await d1Query<OwnGame & { is_duel: number }>(
			`SELECT ${GAME_COLUMNS}, ` +
				`g.game_id IN (${COMPOSITION_GAME_IDS_SQL.duel}) AS is_duel ` +
				`FROM games g WHERE g.game_id = ${sqlStr(gameId)};`,
		)
	)[0];
	if (!row) throw new Error(`No local game ${gameId} (for --game-id).`);
	if (row.is_duel !== 1) {
		throw new Error(
			`Game ${gameId} is not a duel (for --game-id): the walkthrough ` +
				"needs two players, both human.",
		);
	}
	return row;
}

// The game the shots walk: the longest of the owner's duels whose blob is in
// local R2. Longest rather than random, so a re-run records the same game.
export async function discoverOwnGame(duels: OwnGame[]): Promise<OwnGame> {
	const found = await firstWithBlob(duels, "game");
	if (!found) {
		throw new Error(
			`None of the owner's ${duels.length} duels has a blob in ` +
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

// The statuses in which a tournament has a championship bracket, which the
// tournament shot opens on.
const BRACKET_STATUSES = ["championship", "complete"];

// The tournament the shot shows: the one `slug` names, or else the one in its
// championship or complete with the most matches that link a game. A
// tournament with no such match, as a seeded fixture is, is never the
// default. `slug` can still name one, but it has to be in its championship
// or complete.
export async function lookupTournament(
	slug: string | undefined,
): Promise<TournamentRow> {
	const statuses = BRACKET_STATUSES.map(sqlStr).join(", ");
	const filter =
		slug != null
			? `WHERE t.slug = ${sqlStr(slug)} GROUP BY t.tournament_id `
			: `WHERE t.status IN (${statuses}) ` +
				"GROUP BY t.tournament_id HAVING COUNT(m.game_id) > 0 ";
	const row = (
		await d1Query<TournamentRow & { status: string }>(
			"SELECT t.slug AS slug, t.name AS name, t.status AS status " +
				"FROM tournaments t " +
				"LEFT JOIN tournament_rounds r ON r.tournament_id = t.tournament_id " +
				"LEFT JOIN tournament_matches m ON m.round_id = r.round_id " +
				filter +
				"ORDER BY COUNT(m.game_id) DESC, t.created_at DESC LIMIT 1;",
		)
	)[0];
	if (!row) {
		throw new Error(
			slug != null
				? `No local tournament ${slug} (for --tournament).`
				: "No local tournament in its championship or complete has a " +
						"match that links a game. Pass --tournament.",
		);
	}
	if (!BRACKET_STATUSES.includes(row.status)) {
		throw new Error(
			`Tournament ${row.slug} is in ${row.status} (for --tournament): the ` +
				"shot needs its championship bracket.",
		);
	}
	return row;
}
