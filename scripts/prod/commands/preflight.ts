// `./per-ankh prod preflight` — run every safety check, exit non-zero if any
// blocking check failed. No side effects.

import { runGitChecks } from "../checks/git";
import { runAssetChecks } from "../checks/assets";
import { runNpmChecks } from "../checks/npm";
import { runTypescriptChecks } from "../checks/typescript";
import { runSecretChecks } from "../checks/secrets";
import { checkMigrations, listPendingMigrations } from "../checks/migrations";
import type { PendingMigrations } from "../checks/migrations";
import { blockingFailures } from "../types";
import type { CheckContext, CheckResult, ProdOpts } from "../types";
import type { CloudEnv } from "../../lib/environments";
import { printResults } from "../results";
import { info } from "../../lib/format";
import { printJson } from "../../lib/cli";

export interface PreflightReport {
	results: CheckResult[];
	migrations: PendingMigrations;
}

// These wrangler calls run one at a time. Wrangler refreshes an expired OAuth
// login on its first call, and concurrent calls could each try to refresh it.
async function runCloudflareChecks(env: CloudEnv): Promise<PreflightReport> {
	const secrets = await runSecretChecks(env);
	const migrations = await listPendingMigrations(env);
	return { results: [...secrets, checkMigrations(migrations)], migrations };
}

// Exported so `deploy` can reuse the orchestration as its first phase. The
// migration listing is returned too, so `deploy` needn't ask for it again.
export async function runAllChecks(
	opts: ProdOpts,
	env: CloudEnv,
): Promise<PreflightReport> {
	const ctx: CheckContext = {
		allowDirty: opts.allowDirty,
		allowBranch: opts.allowBranch,
	};
	info("Running pre-flight checks...");
	const [git, assets, cloudflare, npm, typescript] = await Promise.all([
		runGitChecks(ctx),
		runAssetChecks(),
		runCloudflareChecks(env),
		runNpmChecks(),
		runTypescriptChecks(),
	]);
	return {
		results: [...git, ...assets, ...cloudflare.results, ...npm, ...typescript],
		migrations: cloudflare.migrations,
	};
}

export async function run(
	_argv: string[],
	opts: ProdOpts,
	env: CloudEnv,
): Promise<void> {
	const { results } = await runAllChecks(opts, env);
	if (opts.json) {
		printJson(results);
	} else {
		printResults(results);
	}
	const failures = blockingFailures(results);
	if (failures.length > 0) {
		process.exit(1);
	}
}
