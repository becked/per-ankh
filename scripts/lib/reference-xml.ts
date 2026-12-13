// Read one Old World info table the way the game assembles it: the base
// Infos/<stem>.xml, then every campaign/scenario overlay
// Mods/*/Infos/<stem>-{add,change}.xml, collapsed by zType with a per-field
// merge so a -change entry that only touches gameplay fields keeps the
// earlier entry's other values.
//
// Uploaded campaign saves carry the civs, tribes and crests those Mods add, so
// a table baked from Infos/ alone is missing rows a real save names. Each
// merged entry records whether the BASE file defined it: nothing in the XML
// flags campaign content, so the file an entry came from is the only derivable
// split — and it is the one that decides whether an unresolvable entry should
// fail the bake (base = parse drift) or warn (campaign = unaudited content).

import { readdir, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

import { XMLParser } from "fast-xml-parser";

import { resolveReferenceXml } from "./paths.js";

/** Every info entry is keyed by its `<zType>`; the rest is per-table. */
export interface ReferenceEntry {
	zType?: string;
}

/** A merged entry plus whether `Infos/<stem>.xml` itself defined it. */
export type WithBase<T> = T & { inBase: boolean };

const parser = new XMLParser({
	ignoreAttributes: true,
	parseTagValue: false,
	ignoreDeclaration: true,
	ignorePiTags: true,
});

// The same parse with attributes kept, under an `@_` prefix. Only a table
// whose entries carry meaning in an attribute needs it: an event story's
// inline `<Subject alias="us">`, which its `<SubjectBonuses>` name.
const attributeParser = new XMLParser({
	ignoreAttributes: false,
	attributeNamePrefix: "@_",
	parseTagValue: false,
	ignoreDeclaration: true,
	ignorePiTags: true,
});

/** `<Root><Entry>…</Entry></Root>` → the entries, however many there are. */
export function parseReferenceEntries<T extends ReferenceEntry>(
	xml: string,
	{ attributes = false }: { attributes?: boolean } = {},
): T[] {
	const parsed = (attributes ? attributeParser : parser).parse(xml) as {
		Root?: { Entry?: T | T[] };
	};
	const raw = parsed.Root?.Entry;
	return raw == null ? [] : Array.isArray(raw) ? raw : [raw];
}

function definedFields<T extends object>(o: T): Partial<T> {
	return Object.fromEntries(
		Object.entries(o).filter(([, v]) => v !== undefined),
	) as Partial<T>;
}

/**
 * Base + Mods for one info table, keyed by zType. Mods are visited in
 * directory-name order, `-add` before `-change` within each, so the merge is
 * deterministic across machines.
 */
export async function loadMergedEntries<T extends ReferenceEntry>(
	stem: string,
): Promise<Map<string, WithBase<T>>> {
	const xmlDir = resolveReferenceXml();
	const merged = new Map<string, WithBase<T>>();

	const absorb = (entries: T[], inBase: boolean): void => {
		for (const e of entries) {
			if (!e.zType) continue;
			const prev = merged.get(e.zType);
			merged.set(
				e.zType,
				prev == null
					? { ...e, inBase }
					: { ...prev, ...definedFields(e), inBase: prev.inBase || inBase },
			);
		}
	};

	absorb(
		parseReferenceEntries<T>(
			await readFile(resolve(xmlDir, "Infos", `${stem}.xml`), "utf-8"),
		),
		true,
	);
	const modsRoot = resolve(xmlDir, "Mods");
	const mods = (await readdir(modsRoot, { withFileTypes: true }))
		.filter((e) => e.isDirectory())
		.map((e) => e.name)
		.sort();
	for (const mod of mods) {
		for (const suffix of ["add", "change"]) {
			const path = resolve(modsRoot, mod, "Infos", `${stem}-${suffix}.xml`);
			if (!existsSync(path)) continue;
			absorb(parseReferenceEntries<T>(await readFile(path, "utf-8")), false);
		}
	}
	return merged;
}

// A table the game splits across Infos/<stem>.xml and Infos/<stem>-*.xml,
// keyed by zType and merged in the order Infos.ReadInfoListData (Infos.cs:810)
// reads one: the base file, the add files in file-name order, then the change
// files (Infos.cs:887). A file is a change file when its last "-" suffix is
// "-change", as ModPath.IsMatchingFilename in the client decides. A later
// entry overrides the fields it carries. A key defined twice outside the
// change files is an error the game logs (Infos.readInfoTypes, Infos.cs:3127);
// here it merges the same way. Mods/ is a scenario's, not the game's, and is
// not read. `attributes` keeps each element's attributes (parseReferenceEntries).
export async function loadSplitTable<T extends ReferenceEntry>(
	stem: string,
	{ attributes = false }: { attributes?: boolean } = {},
): Promise<Map<string, T>> {
	const infosDir = resolve(resolveReferenceXml(), "Infos");
	const files = (await readdir(infosDir))
		.filter((f) => f.startsWith(`${stem}-`) && f.endsWith(".xml"))
		.sort();
	const isChange = (f: string): boolean => f.endsWith("-change.xml");
	const ordered = [
		...(existsSync(resolve(infosDir, `${stem}.xml`)) ? [`${stem}.xml`] : []),
		...files.filter((f) => !isChange(f)),
		...files.filter(isChange),
	];
	const merged = new Map<string, T>();
	for (const xml of await Promise.all(
		ordered.map((f) => readFile(resolve(infosDir, f), "utf-8")),
	)) {
		for (const e of parseReferenceEntries<T>(xml, { attributes })) {
			if (!e.zType) continue;
			const prev = merged.get(e.zType);
			merged.set(e.zType, prev == null ? e : { ...prev, ...definedFields(e) });
		}
	}
	return merged;
}

/** A text entry: its zType and its text in each language column, as `en-US`. */
export type TextEntry = ReferenceEntry & Record<string, string | undefined>;

/**
 * The game's text table, every Infos/text-*.xml, merged as loadSplitTable
 * merges a table. text-change.xml redefines 9 keys that text-helptext.xml,
 * text-ui.xml and text-infos.xml define. A later entry overrides only the
 * language columns it carries, as InfoText.Read (InfoBase.cs:6887) does.
 */
export function loadTextEntries(): Promise<Map<string, TextEntry>> {
	return loadSplitTable<TextEntry>("text");
}

/** Each text key's English (`en-US`), for the keys that have one. */
export async function loadEnglishText(): Promise<Map<string, string>> {
	const english = new Map<string, string>();
	for (const [key, entry] of await loadTextEntries()) {
		const text = entry["en-US"];
		if (text) english.set(key, text);
	}
	return english;
}

interface GenderedPair {
	zIndex?: string;
	zValue?: string;
}
interface GenderedTextEntry extends ReferenceEntry {
	Texts?: { Pair?: GenderedPair | GenderedPair[] } | "";
}

/**
 * Each gendered text's masculine TEXT_* key, by the gendered text's zType,
 * from every Infos/genderedText*.xml, merged as loadSplitTable merges a table.
 * The masculine text is the one the game reads when no gender is given:
 * TextManager.GetText (TextManager.cs:434) falls back to
 * DefaultGrammaticalGender (TextManager.cs:75), the grammatical gender of
 * MALE_GENDER, which is GRAMMATICAL_GENDER_MASCULINE. All 1,042 entries
 * carry one.
 */
export async function loadMasculineTextKeys(): Promise<Map<string, string>> {
	const keys = new Map<string, string>();
	for (const [zType, entry] of await loadSplitTable<GenderedTextEntry>(
		"genderedText",
	)) {
		const pairs = entry.Texts === "" ? undefined : entry.Texts?.Pair;
		const list = pairs == null ? [] : Array.isArray(pairs) ? pairs : [pairs];
		const key = list.find(
			(p) => p.zIndex === "GRAMMATICAL_GENDER_MASCULINE",
		)?.zValue;
		if (key) keys.set(zType, key);
	}
	return keys;
}
