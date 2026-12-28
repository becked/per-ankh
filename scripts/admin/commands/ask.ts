// `./per-ankh admin ask <status|off|on>` — the off switch for Explore ask
// (issue #380). It covers every surface that takes a question, such as the
// input on /stats/explore and the Discord bot's /per-ankh ask command.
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
// shares the monthly budget with the screenshot and article classifiers and the
// momentum summary, so its own spend alone does not say whether it is about to
// pause.
//
// It also shows how many questions were asked this month and today on the
// site and through the Discord bot's /per-ankh ask command (the `source`
// column).

import { ASK_DISABLED_KEY } from "../../../cloud/src/query/ask";
import {
	QUESTIONS_BY_SOURCE_SQL,
	type QuestionSourceRow,
} from "../../../cloud/src/query/ask-usage";
import {
	dailyCeilingFeatures,
	spendUsd,
	USAGE_SINCE_SQL,
	type UsageRow,
} from "../../../cloud/src/ai-usage";
import { type CommandOpts, printJson } from "../../lib/cli";
import { info } from "../../lib/format";
import {
	isSwitchedOff,
	switchOff,
	switchOn,
	type KvSwitch,
} from "../kv-switch";
import { d1Query, getTarget } from "../wrangler";

export async function run(argv: string[], opts: CommandOpts): Promise<void> {
	switch (argv[0]) {
		case "status":
			return runStatus(opts);
		case "off":
			return switchOff(ASK_SWITCH, opts);
		case "on":
			return switchOn(ASK_SWITCH, opts);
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
			"  status   Show whether Explore ask is on or off, the current",
			"           UTC month's Workers AI spend by feature, and the spend today",
			"           of Explore ask, the classifier and the momentum summary, and",
			"           the questions asked this month and today by source (the site",
			"           or the Discord bot)",
			"  off      Switch it off, on the site and in the Discord bot: every question",
			"           is refused before the model is called. The Show buttons on",
			"           earlier bot replies still work",
			"  on       Switch it back on",
			"",
			`The switch is the SESSIONS_KV key ${ASK_DISABLED_KEY}; no other key is`,
			"touched. A change reaches every location within about a minute. The",
			"Explore builder keeps working either way.",
			"",
		].join("\n"),
	);
}

const ASK_SWITCH: KvSwitch = { key: ASK_DISABLED_KEY, name: "Explore ask" };

// Four decimals: a question costs a fraction of a cent, so two decimals show
// a normal day's spend as $0.00.
function usd(amount: number): string {
	return `$${amount.toFixed(4)}`;
}

// "site 41, discord 12", or "none".
function bySource(rows: QuestionSourceRow[]): string {
	if (rows.length === 0) return "none";
	return rows
		.map((row) => `${row.source ?? "not recorded"} ${row.questions}`)
		.join(", ");
}

async function runStatus(opts: CommandOpts): Promise<void> {
	const off = await isSwitchedOff(ASK_DISABLED_KEY);
	const month = await d1Query<UsageRow>(USAGE_SINCE_SQL.month);
	const day = await d1Query<UsageRow>(USAGE_SINCE_SQL.day);
	const monthQuestions = await d1Query<QuestionSourceRow>(
		QUESTIONS_BY_SOURCE_SQL.month,
	);
	const dayQuestions = await d1Query<QuestionSourceRow>(
		QUESTIONS_BY_SOURCE_SQL.day,
	);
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
			ask_month_questions_by_source: monthQuestions,
			ask_day_questions_by_source: dayQuestions,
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
	info(`Explore ask questions this month (UTC): ${bySource(monthQuestions)}`);
	info(`Explore ask questions today (UTC): ${bySource(dayQuestions)}`);
	info(`Classifier today (UTC): ${usd(classifierDaySpendUsd)} spent`);
	info(
		`Momentum summary today (UTC): ${usd(momentumSummaryDaySpendUsd)} spent`,
	);
}
