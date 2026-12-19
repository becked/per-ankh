// Orchestrator for changelog generation. Shared by every command that
// generates a changelog, such as the standalone `./per-ankh prod changelog`,
// so they produce identical output.

import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
	groupByType,
	parseCommit,
	prependToChangelog,
	renderEntry,
	type Commit,
} from "./generate";
import {
	commitChangelog,
	commitsSince,
	createDeployTag,
	lastDeployTag,
	repoRoot,
	shortSha,
} from "./git";

// First-run fallback. After the backfill commit lands, every subsequent run
// will pick up a real `deploy/*` tag and ignore this.
const BACKFILL_SINCE = "v0.3.0";

export interface ChangelogRunOpts {
	since?: string;
	write: boolean;
	edit: boolean;
}

export interface ChangelogResult {
	since: string;
	stamp: string;
	entry: string;
	commits: Commit[];
	skipped: boolean;
	wrote: boolean;
	committed: boolean;
	tagged: boolean;
}

function todayLocal(): string {
	const d = new Date();
	const y = d.getFullYear();
	const m = String(d.getMonth() + 1).padStart(2, "0");
	const day = String(d.getDate()).padStart(2, "0");
	return `${y}-${m}-${day}`;
}

// The stamp goes in package.json's version, and in the two copies of it that
// package-lock.json keeps: its own top level and its root package. A lockfile
// left behind is rewritten by the next npm install.
function bumpPackageVersion(stamp: string): void {
	setVersion("package.json", stamp, [
		["top-level", /^(\t"version"\s*:\s*)"[^"]*"/m],
	]);
	setVersion("package-lock.json", stamp, [
		["top-level", /^(\t"version"\s*:\s*)"[^"]*"/m],
		[
			"root package",
			/("packages"\s*:\s*\{\s*""\s*:\s*\{[^{}]*?"version"\s*:\s*)"[^"]*"/,
		],
	]);
}

function setVersion(
	file: string,
	stamp: string,
	fields: [name: string, pattern: RegExp][],
): void {
	const path = resolve(repoRoot(), file);
	let content = readFileSync(path, "utf8");
	for (const [name, pattern] of fields) {
		const updated = content.replace(pattern, `$1"${stamp}"`);
		if (updated === content) {
			throw new Error(`${file} ${name} \`version\` field not found`);
		}
		content = updated;
	}
	writeFileSync(path, content);
}

function openInEditor(filePath: string): void {
	const editor = process.env.EDITOR ?? "vi";
	const r = spawnSync(editor, [filePath], { stdio: "inherit" });
	if (r.status !== 0) {
		throw new Error(
			`Editor (${editor}) exited with code ${r.status}; aborting.`,
		);
	}
}

export async function runChangelog(
	opts: ChangelogRunOpts,
): Promise<ChangelogResult> {
	const since = opts.since ?? (await lastDeployTag()) ?? BACKFILL_SINCE;

	const lines = await commitsSince(since);
	const commits: Commit[] = [];
	for (const l of lines) {
		const c = parseCommit(l);
		if (c) commits.push(c);
	}

	const date = todayLocal();
	const sha = await shortSha("HEAD");
	const stamp = `${date}-${sha}`;

	if (commits.length === 0) {
		return {
			since,
			stamp,
			entry: "",
			commits,
			skipped: true,
			wrote: false,
			committed: false,
			tagged: false,
		};
	}

	const groups = groupByType(commits);
	const entry = renderEntry({ stamp, date, groups });

	if (!opts.write) {
		return {
			since,
			stamp,
			entry,
			commits,
			skipped: false,
			wrote: false,
			committed: false,
			tagged: false,
		};
	}

	const changelogPath = resolve(repoRoot(), "CHANGELOG.md");
	const existing = readFileSync(changelogPath, "utf8");
	const next = prependToChangelog(existing, entry);
	writeFileSync(changelogPath, next);
	bumpPackageVersion(stamp);

	if (opts.edit) {
		openInEditor(changelogPath);
	}

	await commitChangelog(stamp);
	await createDeployTag(stamp);

	return {
		since,
		stamp,
		entry,
		commits,
		skipped: false,
		wrote: true,
		committed: true,
		tagged: true,
	};
}
