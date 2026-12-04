// Bake Old World's achievement tables from the OW reference XML. Two modules,
// for two readers that want different halves of the same data, and a count
// for the Worker:
//
//   src/lib/generated/achievements.ts — each achievement's English name,
//     description and icon name, in achievement.xml order and then the
//     scenario overlays'. The profile's Achievements tab reads it.
//   src/lib/generated/achievement-log-titles.ts — every language's
//     "Achievement Unlocked: {title}" prefix, and each title's index into one
//     list of ids. The parser reads it, and nothing else should: it is ten
//     languages of titles, 45 KB gzipped, and it rides in the upload worker's
//     chunk alone.
//   cloud/src/generated/achievement-count.ts — how many achievements the
//     first module lists. The Worker's blob schema bounds player_achievements
//     by it. The Worker needs the count and not the table, so it gets a
//     module of its own rather than a twin of achievements.ts.
//
// Why the parser needs the second table. A save records an achievement two
// ways (see src/lib/parser/derive/player-achievements.ts). One of them is a
// PermanentLogList line that carries no id, only the text the awarding client
// rendered: `TEXT("TEXT_GAME_PLAYER_ACHIEVEMENT_UNLOCKED", TEXTVAR(mName))` in
// the REMOVE_ACHIEVEMENT_UNLOCKED case of `Game.handleAction` (Game.cs:16807),
// in whatever language that client ran. Reading the id back means matching the
// title in that language. Measured over test-data/saves/: 271 of the 303 lines
// are English and 32 Russian.
//
// SOURCES (local-only, via the Reference/ symlink resolved by paths.ts):
//   Reference/XML/Infos/achievement.xml + Mods/*/Infos/achievement-add.xml —
//     <zType>, <Name> (title key), <HelpText>, <IconName>. The Greece and
//     Egypt scenarios add theirs as overlays, read through loadMergedEntries.
//   Reference/XML/Infos/text-*.xml — every language's text for those keys.
//     Titles are split across text-achievementTitle.xml and three DLC files,
//     so all text-*.xml are merged, as the other name bakers do.
//   Reference/XML/Mods/*/Infos/*text*.xml — the scenario achievements' text,
//     which ships with each mod (see main).
//
// The only markup achievement text carries is `{gt}` (the two Free-For-All
// titles, "Play a Free-For-All Game ({gt}2 Players)"), which the game renders
// as ">" — the save's own log line reads "(>2 Players)". The bake fails on any other brace
// token, so a new one can't reach the parser's lookup undecoded.
//
// A title two achievements share within one language is left out of that
// language's map: the log line can't say which of the two was earned. 25
// titles across the ten languages, one of them English ("Alexander the Great"
// is both ACHIEVEMENT_ALEXANDER_THE_GREAT and the Greece 5 scenario's
// ACHIEVEMENT_GREECE5_VICTORY_BEST); Russian "Могучий" is both COGNOMEN_MIGHTY
// and COGNOMEN_STRONG. The summary line counts them per language.
//
// OUTPUT: all three modules, checked in and self-contained — no .bake/
// sidecar, no finalize step.
//
// Run: npm run bake:achievements

import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { format as prettierFormat, resolveConfig } from "prettier";

import { resolveReferenceXml } from "./lib/paths.js";
import {
	loadMergedEntries,
	parseReferenceEntries,
} from "./lib/reference-xml.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..");
const ACHIEVEMENTS_TS = resolve(REPO_ROOT, "src/lib/generated/achievements.ts");
const LOG_TITLES_TS = resolve(
	REPO_ROOT,
	"src/lib/generated/achievement-log-titles.ts",
);
const COUNT_TS = resolve(REPO_ROOT, "cloud/src/generated/achievement-count.ts");

const LOG_LINE_KEY = "TEXT_GAME_PLAYER_ACHIEVEMENT_UNLOCKED";

// The languages text-*.xml carries, in the files' own column order.
const LANGUAGES = [
	"en-US",
	"es",
	"de",
	"fr",
	"ja",
	"zh-TW",
	"ru",
	"zh-CN",
	"pt-BR",
	"ko",
] as const;
type Language = (typeof LANGUAGES)[number];

interface AchievementEntry {
	zType?: string;
	Name?: string;
	HelpText?: string;
	IconName?: string;
}
type TextEntry = { zType?: string } & Partial<Record<Language, string>>;

// `{gt}` is the one token achievement text uses; anything else left in braces
// is a token this bake doesn't know how to render.
function decodeText(raw: string, key: string): string {
	const text = raw.replace(/\{gt\}/g, ">").trim();
	if (/[{}]/.test(text)) {
		throw new Error(`bake-achievements: unknown token in ${key}: ${text}`);
	}
	return text;
}

async function writeModule(path: string, lines: string[]): Promise<boolean> {
	const config = await resolveConfig(path);
	const formatted = await prettierFormat(lines.join("\n"), {
		...config,
		parser: "typescript",
		filepath: path,
	});
	await mkdir(dirname(path), { recursive: true });
	if (existsSync(path) && (await readFile(path, "utf-8")) === formatted) {
		return false;
	}
	await writeFile(path, formatted);
	return true;
}

async function main(): Promise<void> {
	const xmlDir = resolveReferenceXml();
	const infosDir = resolve(xmlDir, "Infos");
	const textFiles = (await readdir(infosDir))
		.filter((f) => /^text-.*\.xml$/.test(f))
		.sort()
		.map((f) => resolve(infosDir, f));

	// The scenario achievements' text ships with their mod rather than in
	// Infos/ (Mods/EgyptCampaign/Infos/preload-text-add.xml holds
	// TEXT_ACHIEVEMENT_EGYPT1_DEFEAT_TITLE), so every mod text file is read
	// too, after the base files. A key the base files already define keeps the
	// base text: a mod's file is that mod's context, not the game's.
	const modsRoot = resolve(xmlDir, "Mods");
	const modTextFiles: string[] = [];
	for (const mod of (await readdir(modsRoot, { withFileTypes: true }))
		.filter((e) => e.isDirectory())
		.map((e) => e.name)
		.sort()) {
		const dir = resolve(modsRoot, mod, "Infos");
		if (!existsSync(dir)) continue;
		for (const f of (await readdir(dir)).sort()) {
			if (/text.*\.xml$/i.test(f)) modTextFiles.push(resolve(dir, f));
		}
	}

	const textByKey = new Map<string, TextEntry>();
	for (const xml of await Promise.all(
		[...textFiles, ...modTextFiles].map((p) => readFile(p, "utf-8")),
	)) {
		for (const t of parseReferenceEntries<TextEntry>(xml)) {
			if (t.zType && !textByKey.has(t.zType)) textByKey.set(t.zType, t);
		}
	}

	const merged = await loadMergedEntries<AchievementEntry>("achievement");

	// ---- Display table (English) ----
	const achievements: Record<
		string,
		{ name: string; description: string; icon: string }
	> = {};
	for (const [zType, e] of merged) {
		const name = e.Name ? textByKey.get(e.Name)?.["en-US"] : undefined;
		const help = e.HelpText ? textByKey.get(e.HelpText)?.["en-US"] : undefined;
		if (!name || !help || !e.IconName) {
			throw new Error(
				`bake-achievements: ${zType} is missing its English name, help text or icon`,
			);
		}
		achievements[zType] = {
			name: decodeText(name, e.Name!),
			description: decodeText(help, e.HelpText!),
			icon: e.IconName,
		};
	}

	// ---- Log-line lookup (every language) ----
	const lineTemplate = textByKey.get(LOG_LINE_KEY);
	if (!lineTemplate) {
		throw new Error(`bake-achievements: no text for ${LOG_LINE_KEY}`);
	}
	// Titles point into this list rather than repeating the zType in every
	// language, which would make the zTypes most of the module's bytes.
	const ids = [...merged.keys()];
	const ambiguous: Record<string, number> = {};
	const logTitles = LANGUAGES.map((lang) => {
		const template = lineTemplate[lang];
		// The title is the line's only substitution, and it comes last in every
		// language — so the line is a fixed prefix and then the title.
		const match = template?.match(/^(.*?)\{0(?:_achievement)?\}$/s);
		if (!match) {
			throw new Error(
				`bake-achievements: ${LOG_LINE_KEY} (${lang}) no longer ends with its title: ${template}`,
			);
		}
		const byTitle = new Map<string, Set<string>>();
		for (const [zType, e] of merged) {
			const raw = e.Name ? textByKey.get(e.Name)?.[lang] : undefined;
			if (!raw) continue;
			const title = decodeText(raw, e.Name!);
			const set = byTitle.get(title) ?? new Set<string>();
			set.add(zType);
			byTitle.set(title, set);
		}
		const titles: Record<string, number> = {};
		for (const title of [...byTitle.keys()].sort()) {
			const zTypes = byTitle.get(title)!;
			if (zTypes.size > 1) {
				ambiguous[lang] = (ambiguous[lang] ?? 0) + 1;
				continue;
			}
			titles[title] = ids.indexOf([...zTypes][0]);
		}
		return { lang, prefix: match[1], titles };
	});

	const wroteAchievements = await writeModule(ACHIEVEMENTS_TS, [
		"// AUTO-GENERATED by scripts/bake-achievements.ts. Do not edit.",
		"// Run `npm run bake:achievements` to refresh from Reference/XML.",
		"",
		"/** One achievement as the game names it: its English title, the help",
		" *  text that says how it is earned, and its <IconName>. */",
		"export interface AchievementInfo {",
		"\treadonly name: string;",
		"\treadonly description: string;",
		"\treadonly icon: string;",
		"}",
		"",
		"// Every achievement in achievement.xml order, then the scenario overlays",
		"// (Mods/*/Infos/achievement-add.xml) in mod-directory order.",
		"export const ACHIEVEMENTS: Readonly<Record<string, AchievementInfo>> =",
		`${JSON.stringify(achievements)};`,
		"",
	]);

	const wroteLogTitles = await writeModule(LOG_TITLES_TS, [
		"// AUTO-GENERATED by scripts/bake-achievements.ts. Do not edit.",
		"// Run `npm run bake:achievements` to refresh from Reference/XML.",
		"",
		"/** One language's achievement log line: the text the game writes before",
		" *  the title, and each title's index into ACHIEVEMENT_IDS. A title two",
		" *  achievements share in this language is absent. */",
		"export interface AchievementLogLanguage {",
		"\treadonly lang: string;",
		"\treadonly prefix: string;",
		"\treadonly titles: Readonly<Record<string, number>>;",
		"}",
		"",
		"// Every achievement zType, in the order ACHIEVEMENTS lists them.",
		`export const ACHIEVEMENT_IDS: readonly string[] = ${JSON.stringify(ids)};`,
		"",
		`// ${LOG_LINE_KEY}, split at its title, in every language`,
		"// text-*.xml carries. The parser reads this table alone.",
		"export const ACHIEVEMENT_LOG_TITLES: readonly AchievementLogLanguage[] =",
		`${JSON.stringify(logTitles)};`,
		"",
	]);

	const count = Object.keys(achievements).length;
	const wroteCount = await writeModule(COUNT_TS, [
		"// AUTO-GENERATED by scripts/bake-achievements.ts. Do not edit.",
		"// Run `npm run bake:achievements` to refresh from Reference/XML.",
		"",
		"// How many achievements ACHIEVEMENTS (src/lib/generated/achievements.ts)",
		"// lists: achievement.xml and then the scenario overlays.",
		`export const ACHIEVEMENT_COUNT = ${count};`,
		"",
	]);

	console.log(
		`bake-achievements: ${count} achievements, ${LANGUAGES.length} log languages ` +
			`(shared titles left out: ${JSON.stringify(ambiguous)}) → ` +
			`${wroteAchievements ? "achievements.ts" : "achievements.ts unchanged"}, ` +
			`${wroteLogTitles ? "achievement-log-titles.ts" : "achievement-log-titles.ts unchanged"}, ` +
			`${wroteCount ? "achievement-count.ts" : "achievement-count.ts unchanged"}`,
	);
}

await main();
