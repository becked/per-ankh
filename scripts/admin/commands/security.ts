// Account security operations:
//   sign-out <user_id>   — delete every session the user has
//   nuke-user <user_id>  — delete every cloud game owned by the user, their R2
//                          blobs, and the user record itself

import {
	d1Batch,
	d1Exec,
	d1Query,
	getTarget,
	kvBulkDelete,
	kvBulkGet,
	kvList,
	sqlStr,
} from "../wrangler";
import { deleteGames } from "./games";
import { deleteUserArticles } from "./articles";
import { confirmNuke, confirmYesNo } from "../../lib/confirm";
import { info, ok } from "../../lib/format";
import { type CommandOpts, parseFlags, printJson } from "../../lib/cli";
import {
	SESSION_KEY_PREFIX,
	type SessionData,
} from "../../../cloud/src/session";

// ─── sign-out ──────────────────────────────────────────────────────────────
//
// Old World Discord membership is checked only at sign-in (issue #486), so a
// user removed from the server stays signed in until their session expires.
// This ends those sessions, and their next sign-in is checked.

// The key carries only the token, so finding a user's sessions means reading
// every session's value.
async function findSessionKeys(userId: string): Promise<string[]> {
	const keys = await kvList(SESSION_KEY_PREFIX);
	const values = await kvBulkGet(keys.map((k) => k.name));
	const found: string[] = [];
	for (const [key, value] of values) {
		const session = JSON.parse(value) as SessionData;
		if (session.user_id === userId) found.push(key);
	}
	return found;
}

// Session keys are live tokens, so the output carries a count and never a key.
export async function runSignOut(
	argv: string[],
	opts: CommandOpts,
): Promise<void> {
	const { positional } = parseFlags(argv);
	const userId = positional[0];
	if (!userId) {
		throw new Error("Usage: ./per-ankh admin sign-out <user_id>");
	}

	const userRows = await d1Query<{ display_name: string }>(
		`SELECT display_name FROM users WHERE user_id = ${sqlStr(userId)}`,
	);
	const user = userRows[0];
	if (!user) {
		throw new Error(`User not found: ${userId}`);
	}

	const keys = await findSessionKeys(userId);
	const sessions = `${keys.length} session${keys.length === 1 ? "" : "s"}`;

	if (keys.length > 0) {
		if (
			!opts.yes &&
			!(await confirmYesNo(
				`Sign out ${user.display_name} (${userId}) on ${getTarget()}? Deletes ${sessions}.`,
			))
		) {
			info("Cancelled.");
			return;
		}
		await kvBulkDelete(keys);
		const metadata = JSON.stringify({ sessions_deleted: keys.length });
		await d1Exec(`
			INSERT INTO events (event_type, user_id, metadata)
			VALUES ('sign_out_user', ${sqlStr(userId)}, ${sqlStr(metadata)})
		`);
	}

	if (opts.json) {
		printJson({
			user_id: userId,
			display_name: user.display_name,
			sessions_deleted: keys.length,
		});
		return;
	}
	if (keys.length === 0) {
		info(`User ${user.display_name} (${userId}) has no sessions.`);
		return;
	}
	ok(
		`Signed out ${user.display_name} (${userId}): ${sessions} deleted. Every location within about a minute.`,
	);
}

// ─── nuke-user (cloud-rewrite world) ───────────────────────────────────────
//
// Order matters: games has no ON DELETE clause on its users FK, so we must
// delete games BEFORE users. Cascades handle player_summaries, game_player_turn,
// tech_events, law_events (from games), and collections, user_online_ids
// (from users).
//
// Tournament tables ALSO reference users(user_id) but WITHOUT ON DELETE CASCADE
// (tournament_admins, tournament_slots, tournament_matches.reported_by_user_id,
// tournament_beta_users.user_id/granted_by_user_id,
// tournament_match_casters.user_id). D1 enforces FKs, so a bare DELETE FROM
// users throws for anyone who ever touched a tournament — we clear those
// references first (null the nullable ones, delete the NOT NULL / own rows).
// The 0024/0025 slot_a/b_user_id and caster_user_id columns, and the 0066
// prediction seat columns (slot_a/b_user_id, picked_user_id), are plain TEXT
// with no FK, so they don't block and are left as a historical snapshot.
//
// Any new table that FK-references users(user_id) has to be cleared before the
// user delete below, or nuke-user starts failing for everyone who appears in
// it. The article tables are cleared by deleteUserArticles (./articles.ts).

export async function runNukeUser(
	argv: string[],
	opts: CommandOpts,
): Promise<void> {
	const { positional } = parseFlags(argv);
	const userId = positional[0];
	const reason = positional[1] ?? "nuked via admin CLI";
	if (!userId) {
		throw new Error("Usage: ./per-ankh admin nuke-user <user_id> [reason]");
	}

	const userRows = await d1Query<{
		user_id: string;
		display_name: string;
	}>(
		`SELECT user_id, display_name FROM users WHERE user_id = ${sqlStr(userId)}`,
	);
	const user = userRows[0];
	if (!user) {
		throw new Error(`User not found: ${userId}`);
	}

	const gameRows = await d1Query<{ game_id: string }>(
		`SELECT game_id FROM games WHERE user_id = ${sqlStr(userId)}`,
	);
	const gameCount = gameRows.length;

	if (!opts.yes) {
		const yes = await confirmNuke(
			`NUKE USER: ${user.display_name} (${userId})\n` +
				`  1. Delete ${gameCount} game(s) + their R2 objects and\n` +
				`     any screenshots (objects + edge cache)\n` +
				`  2. Delete their articles + article images (objects + edge cache), and their\n` +
				`     reports on other articles\n` +
				`  3. Clear tournament references (admin grants, own beta grant, and cast\n` +
				`     appearances removed; slot claims, reported-by, and granted-by nulled)\n` +
				`  4. Delete the user record + collections + online_ids\n` +
				`  5. KV sessions are NOT cleared — stale tokens will 401 on next call`,
		);
		if (!yes) {
			info("Cancelled.");
			return;
		}
	}

	if (gameCount > 0) {
		await deleteGames(gameRows.map((g) => g.game_id));
	} else {
		info("User has no games.");
	}

	await deleteUserArticles(userId);

	// Clear non-cascading tournament references before the user delete (see the
	// header comment). Null the nullable references to preserve tournament
	// history; delete the rows keyed NOT NULL on this user (their admin grants)
	// and their own beta-allowlist entry.
	info("Clearing tournament references...");
	await d1Batch([
		`DELETE FROM tournament_admins WHERE user_id = ${sqlStr(userId)}`,
		`DELETE FROM tournament_beta_users WHERE user_id = ${sqlStr(userId)}`,
		`UPDATE tournament_beta_users SET granted_by_user_id = NULL WHERE granted_by_user_id = ${sqlStr(userId)}`,
		`UPDATE tournament_slots SET user_id = NULL WHERE user_id = ${sqlStr(userId)}`,
		`UPDATE tournament_matches SET reported_by_user_id = NULL WHERE reported_by_user_id = ${sqlStr(userId)}`,
		// Cast appearances (migration 0034). user_id is NOT NULL and part of the
		// primary key, so these are deleted rather than nulled — like the admin
		// grants above. The `parts` blob keeps the caster entry, so the cast is
		// still credited by name on the match; only the profile-attribution index
		// drops. Nothing re-derives it afterwards (syncMatchCasters only runs on a
		// parts write), which is the intended end state for a nuked user.
		`DELETE FROM tournament_match_casters WHERE user_id = ${sqlStr(userId)}`,
		// Championship predictions (migration 0066): the user's own picks. The
		// FK cascades, but this path doesn't rely on it.
		`DELETE FROM tournament_predictions WHERE user_id = ${sqlStr(userId)}`,
		`DELETE FROM tournament_champion_predictions WHERE user_id = ${sqlStr(userId)}`,
	]);

	info("Deleting user record...");
	await d1Exec(`DELETE FROM users WHERE user_id = ${sqlStr(userId)}`);

	// Audit row. metadata is JSON to keep the events table generic.
	const metadata = JSON.stringify({
		reason,
		display_name: user.display_name,
		games_deleted: gameCount,
	});
	await d1Exec(`
		INSERT INTO events (event_type, user_id, metadata)
		VALUES ('nuke_user', ${sqlStr(userId)}, ${sqlStr(metadata)})
	`);

	ok(
		`Nuked user ${user.display_name} (${userId}); ${gameCount} game(s) deleted.`,
	);
	// KV sessions are not enumerated; stale tokens hit a 401 on next API call,
	// which is acceptable UX for the rare destructive-op case.
}
