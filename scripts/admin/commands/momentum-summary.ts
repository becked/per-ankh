// `./per-ankh admin momentum-summary <status|off|on|failures|clear>` — the
// off switch and the attempt record for the momentum panel's model-written
// summaries (issue #406, cloud/src/momentum-summary/).
//
// The switch is one SESSIONS_KV key, MOMENTUM_SUMMARY_DISABLED_KEY
// (cloud/src/momentum-summary/summary.ts). A missing key means on and a
// present key means off. This command writes and deletes that key and no
// other: SESSIONS_KV also holds every `session:` and `oauth:` key, so, as with
// `admin ask`, the key name is fixed here rather than taken from the command
// line. Off stops new attempts; stored summaries are still served.
//
// KV changes can take 60 seconds or more to reach every location, so a toggle
// is in effect everywhere within about a minute.
//
// `status` also shows the current UTC month's games and the failed games,
// from the `momentum_summaries` table. What the summaries spend is in the AI
// ledger, which `./per-ankh admin ask status` shows by feature. `failures`
// lists the games whose attempts failed, with the counts and the last reason.
//
// `clear` deletes one game's row or every game's: the text, the attempt count
// and the failure record. A cleared game's next signed-in view starts a new
// attempt, so clearing every game charges again for every duel that is viewed
// while signed in, up to the AI budgets. Switch summaries off first to clear
// without rewriting. A row whose attempt is still running is skipped (see
// store.ts). The game read is cached for non-owners, so viewers can see the
// old text for up to 60 seconds from the edge and up to an hour from their
// browser.

import {
	SUMMARY_FAILURES_SQL,
	SUMMARY_MAX_CHECK_FAILURES,
	SUMMARY_MONTH_TO_DATE_SQL,
	summaryClearCountSql,
	summaryClearSql,
	summaryFailureCountSql,
	type SummaryClearCountRow,
	type SummaryFailureCountRow,
	type SummaryFailureRow,
	type SummaryMonthRow,
} from "../../../cloud/src/momentum-summary/store";
import {
	MOMENTUM_SUMMARY_DISABLED_KEY,
	SUMMARY_MODEL,
	SUMMARY_PROMPT_VERSION,
} from "../../../cloud/src/momentum-summary/summary";
import { confirmYesNo } from "../../lib/confirm";
import { type CommandOpts, parseFlags, printJson } from "../../lib/cli";
import { info, ok, printTable, warn, type Column } from "../../lib/format";
import {
	d1Query,
	getTarget,
	kvBulkDelete,
	kvList,
	kvPut,
	sqlStr,
} from "../wrangler";

export async function run(argv: string[], opts: CommandOpts): Promise<void> {
	switch (argv[0]) {
		case "status":
			return runStatus(opts);
		case "off":
			return runOff(opts);
		case "on":
			return runOn(opts);
		case "failures":
			return runFailures(opts);
		case "clear":
			return runClear(argv.slice(1), opts);
		case undefined:
		case "--help":
		case "-h":
			printHelp();
			return;
		default:
			throw new Error(`Unknown momentum-summary subcommand: ${argv[0]}`);
	}
}

function printHelp(): void {
	process.stdout.write(
		[
			"./per-ankh admin momentum-summary <subcommand>",
			"",
			"  status     Show whether summary generation is on or off, the current",
			"             UTC month's games, and the failed games",
			"  off        Switch it off: no new attempts; stored summaries are still served",
			"  on         Switch it back on",
			"  failures   List games whose attempts failed, with the counts and the",
			`             last reason. A game is not tried again after ${SUMMARY_MAX_CHECK_FAILURES} failed`,
			"             checks under one prompt and model. A model error or a",
			"             timeout is not counted, and is retried after an hour",
			"  clear <game_id> | --all",
			"             Delete one game's summary row, or every game's: the text,",
			"             the attempt count and the failure record. The game's next",
			"             signed-in view writes a new summary unless summaries are off.",
			"             A game whose attempt is still running is skipped",
			"",
			`The switch is the SESSIONS_KV key ${MOMENTUM_SUMMARY_DISABLED_KEY}; no other`,
			"key is touched. A change reaches every location within about a minute.",
			"",
		].join("\n"),
	);
}

// Whether the key exists. Listed by prefix rather than read, because a list
// answers "is it there" without depending on what the value says.
async function isOff(): Promise<boolean> {
	const keys = await kvList(MOMENTUM_SUMMARY_DISABLED_KEY);
	return keys.some((k) => k.name === MOMENTUM_SUMMARY_DISABLED_KEY);
}

async function runStatus(opts: CommandOpts): Promise<void> {
	const off = await isOff();
	const [row] = await d1Query<SummaryMonthRow>(SUMMARY_MONTH_TO_DATE_SQL);
	const games = row?.games ?? 0;
	const [failed] = await d1Query<SummaryFailureCountRow>(
		summaryFailureCountSql(SUMMARY_PROMPT_VERSION, sqlStr(SUMMARY_MODEL)),
	);
	const willRetry = failed?.will_retry ?? 0;
	const outOfTries = failed?.out_of_tries ?? 0;
	if (opts.json) {
		printJson({
			target: getTarget(),
			momentum_summary: off ? "off" : "on",
			month_games: games,
			failed_will_retry: willRetry,
			failed_out_of_tries: outOfTries,
		});
		return;
	}
	info(`Momentum summaries on ${getTarget()}: ${off ? "OFF" : "on"}`);
	info(`This month (UTC): ${games} games attempted`);
	info(
		`Failed: ${willRetry} games will be tried again, ${outOfTries} games are out of tries`,
	);
}

async function runOff(opts: CommandOpts): Promise<void> {
	if (await isOff()) {
		warn(`Momentum summaries are already off on ${getTarget()}.`);
		return;
	}
	if (
		!opts.yes &&
		!(await confirmYesNo(`Switch momentum summaries OFF on ${getTarget()}?`))
	) {
		warn("Aborted.");
		return;
	}
	// The value records when it was switched off. The Worker reads only
	// whether the key exists.
	await kvPut(MOMENTUM_SUMMARY_DISABLED_KEY, new Date().toISOString());
	ok(
		`Momentum summaries switched off on ${getTarget()}. Every location within about a minute.`,
	);
}

async function runOn(opts: CommandOpts): Promise<void> {
	if (!(await isOff())) {
		warn(`Momentum summaries are already on on ${getTarget()}.`);
		return;
	}
	if (
		!opts.yes &&
		!(await confirmYesNo(
			`Switch momentum summaries back ON on ${getTarget()}?`,
		))
	) {
		warn("Aborted.");
		return;
	}
	await kvBulkDelete([MOMENTUM_SUMMARY_DISABLED_KEY]);
	ok(
		`Momentum summaries switched on on ${getTarget()}. Every location within about a minute.`,
	);
}

async function runFailures(opts: CommandOpts): Promise<void> {
	const rows = await d1Query<SummaryFailureRow>(SUMMARY_FAILURES_SQL);
	if (opts.json) {
		printJson(rows);
		return;
	}
	if (rows.length === 0) {
		info(`No failed momentum summary attempts on ${getTarget()}.`);
		return;
	}
	const cols: Column[] = [
		{ header: "GAME", width: 21 },
		{ header: "STATUS", width: 7 },
		{ header: "TRIES", width: 5, align: "right" },
		{ header: "FAILED CHECKS", width: 13, align: "right" },
		{ header: "UPDATED (UTC)", width: 19 },
		{ header: "LAST REASON", width: 60 },
	];
	printTable(
		cols,
		rows.map((r) => [
			r.game_id,
			r.status,
			String(r.attempts),
			String(r.check_failures),
			r.updated_at,
			r.last_error ?? "",
		]),
	);
}

const CLEAR_USAGE =
	"Usage: ./per-ankh admin momentum-summary clear <game_id> | --all";

async function runClear(argv: string[], opts: CommandOpts): Promise<void> {
	const { positional, flags } = parseFlags(argv);
	// parseFlags reads `--all <id>` as the flag's value, so a string here is
	// a game id given alongside --all.
	if (
		typeof flags.all === "string" ||
		(flags.all === true && positional.length > 0)
	) {
		throw new Error(`Give a game id or --all, not both.\n${CLEAR_USAGE}`);
	}
	if (flags.all === true) return runClearAll(opts);
	const gameId = positional[0];
	if (!gameId) throw new Error(CLEAR_USAGE);
	return runClearGame(gameId, opts);
}

async function runClearGame(gameId: string, opts: CommandOpts): Promise<void> {
	const gameLit = sqlStr(gameId);
	const [row] = await d1Query<SummaryClearCountRow>(
		summaryClearCountSql(gameLit),
	);
	if (!row) {
		info(`No momentum summary row for game ${gameId} on ${getTarget()}.`);
		return;
	}
	if (row.clearable !== 1) {
		warn(
			`Game ${gameId} has an attempt running on ${getTarget()}. Try again in a minute.`,
		);
		return;
	}
	if (
		!opts.yes &&
		!(await confirmYesNo(
			`Clear the momentum summary of game ${gameId} (${statusLabel(row)}) on ${getTarget()}?`,
		))
	) {
		warn("Aborted.");
		return;
	}
	const deleted = await d1Query<{ game_id: string }>(summaryClearSql(gameLit));
	if (deleted.length === 0) {
		warn(
			`Game ${gameId}'s row changed before the delete (an attempt started, or the game was deleted). Nothing cleared.`,
		);
		return;
	}
	ok(`Cleared the momentum summary of game ${gameId} on ${getTarget()}.`);
}

async function runClearAll(opts: CommandOpts): Promise<void> {
	const rows = await d1Query<SummaryClearCountRow>(summaryClearCountSql(null));
	const clearable = rows.filter((r) => r.clearable === 1);
	const running = rows
		.filter((r) => r.clearable !== 1)
		.reduce((n, r) => n + r.games, 0);
	const total = clearable.reduce((n, r) => n + r.games, 0);
	if (running > 0) {
		warn(`${running} games have an attempt running and will be skipped.`);
	}
	if (total === 0) {
		info(`No momentum summary rows to clear on ${getTarget()}.`);
		return;
	}
	const breakdown = clearable
		.map((r) => `${r.games} ${statusLabel(r)}`)
		.join(", ");
	if (
		!opts.yes &&
		!(await confirmYesNo(
			`Clear ${total} momentum summaries (${breakdown}) on ${getTarget()}? ` +
				"Each game's next signed-in view writes a new one unless summaries are off.",
		))
	) {
		warn("Aborted.");
		return;
	}
	const deleted = await d1Query<{ game_id: string }>(summaryClearSql(null));
	ok(`Cleared ${deleted.length} momentum summaries on ${getTarget()}.`);
}

// A clearable 'pending' row is an attempt that was cancelled, which is how
// `failures` lists it too.
function statusLabel(row: SummaryClearCountRow): string {
	return row.status === "pending" ? "cancelled" : row.status;
}
