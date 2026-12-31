// Bake the wonder → culture-prereq map from the OW reference XML so the stats
// layer can tell "nobody built it" from "nobody could build it", and the
// wonder → DLC map that says which wonders a game could contain at all.
//
// A wonder in Old World is an improvement flagged <bWonder>. A city has to have
// reached the wonder's <CulturePrereq> before it can be started there. Wonders
// carry no TechPrereq, checked across all 28 entries. Some also need a certain
// tile, such as a coast or a hill, which this table leaves out.
//
// Twelve of the 28 also carry <GameContentRequired>, content that a DLC turns
// on. When the game sets up a map, Game.finishMapPlacement (Game.cs:12459)
// disables every wonder that fails Game.checkGameContent (Game.cs:2988). Many
// saves still don't list a missing DLC's wonders in <ImprovementDisabled>, and
// the save's game version doesn't say which ones, so that list alone reads
// those wonders as available.
//
// SOURCES (local-only, via the Reference/ resolver — set OLD_WORLD_REFERENCE_DIR
// to an OW install or an XML checkout such as the owtournamentatlas repo):
//   Reference/XML/Infos/improvement.xml — <Entry> with <zType>, <bWonder>,
//                                          <CulturePrereq>,
//                                          <GameContentRequired>
//   Reference/XML/Infos/culture.xml     — <Entry> with <zType>, in ascending
//                                          level order (WEAK → LEGENDARY)
//   Reference/XML/Infos/additionalContent.xml — <Entry> per DLC, with <zType>
//                                          (the name a save writes under
//                                          <GameContent>) and <aeGameContent>
//
// OUTPUT: src/lib/generated/wonders.ts (frontend) and cloud/src/generated/
// wonders.ts (Worker) — same module, both generated, no hand-mirroring (the
// law-classes pattern, minus the sidecar). law-classes routes through
// .bake/law-classes.json so bake:finalize emits it alongside the manifests it
// has to reconcile against the atlases; this bake has no asset output, so it
// writes its two modules directly rather than adding a hop that buys nothing.
// Nothing is at risk either way — finalize's reconciliation only unlinks under
// static/atlases/, static/sprites/, and assets/atlas-sources/, never a
// generated module (build-manifests.ts).
//
// Deterministic — re-running with the same XML is byte-identical.
//
// Run: npm run bake:wonders

import { readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { XMLParser } from "fast-xml-parser";

import { resolveReferenceXml } from "./lib/paths.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..");
const OUTPUTS = [
	resolve(REPO_ROOT, "src/lib/generated/wonders.ts"),
	resolve(REPO_ROOT, "cloud/src/generated/wonders.ts"),
];

interface ImprovementEntry {
	zType?: string;
	bWonder?: string | number;
	CulturePrereq?: string;
	GameContentRequired?: string;
}

interface AdditionalContentEntry {
	zType?: string;
	aeGameContent?: { zValue?: string | string[] } | string;
}

interface CultureEntry {
	zType?: string;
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
	const infos = resolve(resolveReferenceXml(), "Infos");

	// culture.xml lists the levels in ascending order; that order IS the
	// ranking, so "does this city clear the prereq" is an index comparison.
	const levels = (
		await loadEntries<CultureEntry>(resolve(infos, "culture.xml"))
	)
		.map((c) => c.zType)
		.filter((z): z is string => !!z && z.startsWith("CULTURE_"));
	if (levels.length === 0) {
		throw new Error("bake-wonders: culture.xml yielded no CULTURE_* levels");
	}

	// Content name → the DLC that turns it on. The two names differ for one of
	// the wonder DLCs (WONDERS_DYNASTIES, DLC_WONDERS_AND_DYNASTIES), so the
	// link has to come from the XML.
	const dlcByContent = new Map<string, string>();
	for (const dlc of await loadEntries<AdditionalContentEntry>(
		resolve(infos, "additionalContent.xml"),
	)) {
		if (!dlc.zType || typeof dlc.aeGameContent !== "object") continue;
		for (const content of [dlc.aeGameContent.zValue ?? []].flat()) {
			dlcByContent.set(content, dlc.zType);
		}
	}

	const improvements = await loadEntries<ImprovementEntry>(
		resolve(infos, "improvement.xml"),
	);
	const wonders: Record<string, string> = {};
	const wonderDlc: Record<string, string> = {};
	for (const i of improvements) {
		if (!i.zType || String(i.bWonder) !== "1") continue;
		const prereq = i.CulturePrereq;
		if (!prereq) {
			// Every base-game wonder has one; a mod entry without it would be
			// buildable from the start, which the eligibility math can't express.
			throw new Error(`bake-wonders: ${i.zType} has no CulturePrereq`);
		}
		if (!levels.includes(prereq)) {
			throw new Error(
				`bake-wonders: ${i.zType} wants unknown culture level ${prereq}`,
			);
		}
		wonders[i.zType] = prereq;
		if (i.GameContentRequired) {
			const dlc = dlcByContent.get(i.GameContentRequired);
			if (!dlc) {
				throw new Error(
					`bake-wonders: no DLC turns on ${i.GameContentRequired}, which ${i.zType} requires`,
				);
			}
			wonderDlc[i.zType] = dlc;
		}
	}
	if (Object.keys(wonders).length === 0) {
		throw new Error(
			"bake-wonders: improvement.xml yielded no <bWonder> entries",
		);
	}

	const body = (record: Record<string, string>) =>
		Object.keys(record)
			.sort()
			.map((k) => `\t${JSON.stringify(k)}: ${JSON.stringify(record[k])},`)
			.join("\n");

	const out =
		`// AUTO-GENERATED by scripts/bake-wonders.ts from Reference/XML/Infos\n` +
		`// (improvement.xml, culture.xml, additionalContent.xml). Do not edit by\n` +
		`// hand — re-run \`npm run bake:wonders\`. Emitted identically to\n` +
		`// src/lib/generated/ and cloud/src/generated/ (frontend + Worker).\n` +
		`//\n` +
		`// Culture levels in ascending order — a city clears a wonder's prereq\n` +
		`// when its own level's index is >= the prereq's.\n` +
		`export const CULTURE_LEVELS: readonly string[] = ${JSON.stringify(levels)};\n\n` +
		`// Wonder (an improvement flagged <bWonder>) → the culture level a city\n` +
		`// must have reached to build it. Some wonders also need a certain tile,\n` +
		`// which isn't listed here.\n` +
		`export const WONDER_CULTURE_PREREQ: Readonly<Record<string, string>> = {\n` +
		`${body(wonders)}\n};\n\n` +
		`// Wonder → the DLC a game needs for it to be in the game at all. A wonder\n` +
		`// with no entry is in the base game.\n` +
		`const WONDER_DLC: Readonly<Record<string, string>> = {\n` +
		`${body(wonderDlc)}\n};\n\n` +
		`// The wonders a game has: every wonder except the ones its save disabled and\n` +
		`// the ones whose DLC it doesn't have. Many saves don't list the second kind\n` +
		`// as disabled. \`enabledDlc\` is the blob's "DLC_A+DLC_B" string, null for\n` +
		`// none.\n` +
		`export function enabledWonders(\n` +
		`\tdisabled: readonly string[],\n` +
		`\tenabledDlc: string | null,\n` +
		`): string[] {\n` +
		`\tconst off = new Set(disabled);\n` +
		`\tconst dlc = new Set(enabledDlc?.split("+"));\n` +
		`\treturn Object.keys(WONDER_CULTURE_PREREQ).filter(\n` +
		`\t\t(w) => !off.has(w) && (!(w in WONDER_DLC) || dlc.has(WONDER_DLC[w])),\n` +
		`\t);\n` +
		`}\n\n` +
		`// Rank of a culture level (-1 when unknown), for prereq comparisons.\n` +
		`export function cultureRank(level: string | null): number {\n` +
		`\treturn level == null ? -1 : CULTURE_LEVELS.indexOf(level);\n` +
		`}\n`;

	for (const path of OUTPUTS) {
		await writeFile(path, out, "utf-8");
	}
	console.log(
		`[wonders] wrote ${Object.keys(wonders).length} wonders across ${levels.length} culture levels → ${OUTPUTS.length} modules`,
	);
}

main().catch((e) => {
	console.error(e);
	process.exit(1);
});
