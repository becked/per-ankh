// Bake the GOAL_<zType> → English display name table from the OW reference XML
// so the Leaders-tab ambition list shows the real in-game name (e.g. "Capture
// Five Foreign Cities") instead of the title-cased internal enum, whose token
// order is meaningless ("Five Capture Cities").
//
// formatEnum() is wrong for essentially every goal: the enum is an internal id
// (GOAL_FIVE_CAPTURE_CITIES, GOAL_FOUR_LIBRARY_2, GOAL_REVEAL_40) while the
// display string is the localized <Name> text. Those strings also carry Unity
// TextMeshPro markup — link(ZTYPE[,N]) entity references and icon(ZTYPE) glyphs —
// which resolveTextMarkup (scripts/lib/text-markup.ts) resolves.
//
// SOURCES (local-only, via the Reference/ symlink resolved by paths.ts):
//   Reference/XML/Infos/goal.xml          — enumerates <Entry> with <zType> and
//                                            <Name> (a TEXT_GOAL_* key).
//   Reference/XML/Infos/text-*.xml        — <Entry> with <zType>TEXT_GOAL_* and
//                                            <en-US>. Base table is text-infos.xml;
//                                            merge all text-*.xml for DLC adds.
//
// OUTPUT: .bake/goal-names.json (gitignored sidecar). The finalize step
// (scripts/build-manifests.ts) reads it and emits the runtime module at
// src/lib/generated/goal-names.ts.
//
// We emit only entries whose resolved name differs from the runtime formatEnum()
// fallback — matching the tech/difficulty bakers — so any goal that happens to
// match formatEnum falls through without a lookup.
//
// Run: npm run bake:goal-names

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { XMLParser } from "fast-xml-parser";

import { resolveReferenceXml } from "./lib/paths.js";
import { loadEnglishText } from "./lib/reference-xml.js";
import { resolveTextMarkup } from "./lib/text-markup.js";
import { formatEnum } from "../src/lib/utils/formatting.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..");
const SIDECAR = resolve(REPO_ROOT, ".bake/goal-names.json");

interface GoalEntry {
	zType?: string;
	Name?: string;
}

const parser = new XMLParser({
	ignoreAttributes: true,
	parseTagValue: false,
	ignoreDeclaration: true,
	ignorePiTags: true,
});

async function loadEntries<T>(path: string): Promise<T[]> {
	const xml = await readFile(path, "utf-8");
	const parsed = parser.parse(xml) as { Root?: { Entry?: T | T[] } };
	const entry = parsed.Root?.Entry;
	if (entry == null) return [];
	return Array.isArray(entry) ? entry : [entry];
}

async function main(): Promise<void> {
	const xmlDir = resolveReferenceXml();
	const infosDir = resolve(xmlDir, "Infos");
	const goalPath = resolve(infosDir, "goal.xml");

	const [goalEntries, textByKey] = await Promise.all([
		loadEntries<GoalEntry>(goalPath),
		loadEnglishText(),
	]);

	const overrides: Record<string, string> = {};
	for (const goal of goalEntries) {
		const zType = goal.zType;
		const nameKey = goal.Name;
		if (!zType || !nameKey) continue;
		if (!zType.startsWith("GOAL_")) continue;

		const raw = textByKey.get(nameKey);
		if (!raw) continue;

		const display = resolveTextMarkup(raw);
		if (!display) continue;

		// Skip goals whose resolved name already matches formatEnum.
		if (display === formatEnum(zType, "GOAL_")) continue;

		overrides[zType] = display;
	}

	// Sort keys for deterministic output.
	const sorted: Record<string, string> = {};
	for (const key of Object.keys(overrides).sort()) {
		sorted[key] = overrides[key];
	}

	await mkdir(dirname(SIDECAR), { recursive: true });
	await writeFile(SIDECAR, JSON.stringify(sorted, null, "\t") + "\n", "utf-8");

	const total = goalEntries.filter((g) => g.zType?.startsWith("GOAL_")).length;
	console.log(
		`bake-goal-names: ${Object.keys(sorted).length} overrides emitted (of ${total} goals) → ${SIDECAR.replace(REPO_ROOT + "/", "")}`,
	);
}

await main();
