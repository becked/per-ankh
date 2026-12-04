// `./per-ankh admin ask <status|off|on>` — the off switch for the Explore ask
// endpoint (POST /v1/query/ask, issue #380).
//
// The switch is one SESSIONS_KV key, ASK_DISABLED_KEY (cloud/src/query/ask.ts).
// A missing key means on and a present key means off. This command writes and
// deletes that key and no other: SESSIONS_KV also holds every `session:` and
// `oauth:` key, so, as with `admin cache`, the key name is fixed here rather
// than taken from the command line.
//
// KV changes can take 60 seconds or more to reach every location, so a toggle
// is in effect everywhere within about a minute.
//
// `status` also shows Workers AI spend from the `ai_usage` table, through the
// same statements and prices the AI budgets use (cloud/src/ai-usage.ts): the
// current UTC month for every feature, which is what the monthly budget sums,
// and the current UTC day for Explore ask, for the classifier features and for
// the momentum summary, which is what each daily ceiling sums. Explore ask
// shares the monthly budget with the screenshot and guide classifiers and the
// momentum summary, so its own spend alone does not say whether it is about to
// pause.

import { ASK_DISABLED_KEY } from "../../../cloud/src/query/ask";
import {
	dailyCeilingFeatures,
	spendUsd,
	USAGE_SINCE_SQL,
	type UsageRow,
} from "../../../cloud/src/ai-usage";
import { confirmYesNo } from "../../lib/confirm";
import { type CommandOpts, printJson } from "../../lib/cli";
import { info, ok, warn } from "../../lib/format";
import { d1Query, getTarget, kvBulkDelete, kvList, kvPut } from "../wrangler";

export async function run(argv: string[], opts: CommandOpts): Promise<void> {
	switch (argv[0]) {
		case "status":
			return runStatus(opts);
		case "off":
			return runOff(opts);
		case "on":
			return runOn(opts);
		case undefined:
		case "--help":
		case "-h":
			printHelp();
			return;
		default:
			throw new Error(`Unknown ask subcommand: ${argv[0]}`);
	}
}

function printHelp(): void {
	process.stdout.write(
		[
			"./per-ankh admin ask <subcommand>",
			"",
			"  status   Show whether the Explore ask input is on or off, the current",
			"           UTC month's Workers AI spend by feature, and the spend today",
			"           of Explore ask, the classifier and the momentum summary",
			"  off      Switch it off: the endpoint refuses before calling the model",
			"  on       Switch it back on",
			"",
			`The switch is the SESSIONS_KV key ${ASK_DISABLED_KEY}; no other key is`,
			"touched. A change reaches every location within about a minute. The",
			"Explore builder keeps working either way.",
			"",
		].join("\n"),
	);
}

// Whether the key exists. Listed by prefix rather than read, because a list
// answers "is it there" without depending on what the value says.
async function isOff(): Promise<boolean> {
	const keys = await kvList(ASK_DISABLED_KEY);
	return keys.some((k) => k.name === ASK_DISABLED_KEY);
}

// Four decimals: a question costs ~$0.0003 to ~$0.0031, so two decimals show
// a normal day's spend as $0.00.
function usd(amount: number): string {
	return `$${amount.toFixed(4)}`;
}

async function runStatus(opts: CommandOpts): Promise<void> {
	const off = await isOff();
	const month = await d1Query<UsageRow>(USAGE_SINCE_SQL.month);
	const day = await d1Query<UsageRow>(USAGE_SINCE_SQL.day);
	const monthSpendUsd = spendUsd(month);
	const askDaySpendUsd = spendUsd(day, dailyCeilingFeatures("ask"));
	const classifierDaySpendUsd = spendUsd(
		day,
		dailyCeilingFeatures("classifier"),
	);
	const momentumSummaryDaySpendUsd = spendUsd(
		day,
		dailyCeilingFeatures("momentum_summary"),
	);
	if (opts.json) {
		printJson({
			target: getTarget(),
			ask: off ? "off" : "on",
			month_spend_usd: monthSpendUsd,
			month_by_feature: month.map((row) => ({
				feature: row.feature,
				units: row.units,
				spend_usd: spendUsd([row]),
			})),
			ask_day_spend_usd: askDaySpendUsd,
			classifier_day_spend_usd: classifierDaySpendUsd,
			momentum_summary_day_spend_usd: momentumSummaryDaySpendUsd,
		});
		return;
	}
	info(`Explore ask on ${getTarget()}: ${off ? "OFF" : "on"}`);
	info(`Workers AI this month (UTC): ${usd(monthSpendUsd)} spent`);
	for (const row of month) {
		info(
			`  ${row.feature}: ${row.units} ${row.feature === "ask" ? "questions" : "calls"}, ${usd(spendUsd([row]))}`,
		);
	}
	info(`Explore ask today (UTC): ${usd(askDaySpendUsd)} spent`);
	info(`Classifier today (UTC): ${usd(classifierDaySpendUsd)} spent`);
	info(
		`Momentum summary today (UTC): ${usd(momentumSummaryDaySpendUsd)} spent`,
	);
}

async function runOff(opts: CommandOpts): Promise<void> {
	if (await isOff()) {
		warn(`Explore ask is already off on ${getTarget()}.`);
		return;
	}
	if (
		!opts.yes &&
		!(await confirmYesNo(`Switch Explore ask OFF on ${getTarget()}?`))
	) {
		warn("Aborted.");
		return;
	}
	// The value records when it was switched off. The endpoint reads only
	// whether the key exists.
	await kvPut(ASK_DISABLED_KEY, new Date().toISOString());
	ok(
		`Explore ask switched off on ${getTarget()}. Every location within about a minute.`,
	);
}

async function runOn(opts: CommandOpts): Promise<void> {
	if (!(await isOff())) {
		warn(`Explore ask is already on on ${getTarget()}.`);
		return;
	}
	if (
		!opts.yes &&
		!(await confirmYesNo(`Switch Explore ask back ON on ${getTarget()}?`))
	) {
		warn("Aborted.");
		return;
	}
	await kvBulkDelete([ASK_DISABLED_KEY]);
	ok(
		`Explore ask switched on on ${getTarget()}. Every location within about a minute.`,
	);
}
