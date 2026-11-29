// `./per-ankh admin momentum-summary <status|off|on|failures>` — the off
// switch and the ledger for the momentum panel's model-written summaries
// (issue #406, cloud/src/momentum-summary/).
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
// `status` also shows the current UTC month's games and spend, from the
// `momentum_summaries` table, through the same statement and prices the
// Worker's monthly budget uses (cloud/src/momentum-summary/store.ts).
// `failures` lists the games whose attempts failed, with the count and the
// last reason.

import {
	SUMMARY_FAILURES_SQL,
	SUMMARY_MAX_ATTEMPTS,
	SUMMARY_MONTH_TO_DATE_SQL,
	summaryMonthToDate,
	type SummaryFailureRow,
	type SummaryMonthRow,
} from "../../../cloud/src/momentum-summary/store";
import { MOMENTUM_SUMMARY_DISABLED_KEY } from "../../../cloud/src/momentum-summary/summary";
import { confirmYesNo } from "../../lib/confirm";
import { type CommandOpts, printJson } from "../../lib/cli";
import { info, ok, printTable, warn, type Column } from "../../lib/format";
import { d1Query, getTarget, kvBulkDelete, kvList, kvPut } from "../wrangler";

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
			"  status     Show whether summary generation is on or off, and the",
			"             current UTC month's games and spend",
			"  off        Switch it off: no new attempts; stored summaries are still served",
			"  on         Switch it back on",
			"  failures   List games whose attempts failed, with the count and the",
			`             last reason (a game is not tried after ${SUMMARY_MAX_ATTEMPTS})`,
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
	const month = summaryMonthToDate(row ?? null);
	if (opts.json) {
		printJson({
			target: getTarget(),
			momentum_summary: off ? "off" : "on",
			month_games: month.games,
			month_spend_usd: month.costUsd,
		});
		return;
	}
	info(`Momentum summaries on ${getTarget()}: ${off ? "OFF" : "on"}`);
	info(
		`This month (UTC): ${month.games} games attempted, $${month.costUsd.toFixed(2)} spent`,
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
		{ header: "UPDATED (UTC)", width: 19 },
		{ header: "LAST REASON", width: 60 },
	];
	printTable(
		cols,
		rows.map((r) => [
			r.game_id,
			r.status,
			String(r.attempts),
			r.updated_at,
			r.last_error ?? "",
		]),
	);
}
