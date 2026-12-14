// Bake the mercenary event table from the OW reference XML: every event story
// with an option that grants the chooser units through a bonus the game flags
// `<bMercenaryUnit>`, with its English title and those accept options.
//
// The parser reads it to turn a save's event history into mercenary offers and
// whether each was taken (src/lib/parser/derive/mercenary-events.ts). The
// Explore `mercenary_event` vocabulary and the Military rail's tooltip read
// the titles.
//
// WHICH EVENTS. An option qualifies when, at some subject index i, its bonus
// (or a bonus nested in that bonus's `aeBonuses`) carries `bMercenaryUnit` and
// an `aiUnits` or `aiBonusUnits` entry, and the units go to the player who
// chose. `Player.makeDecision` (Player.cs:13962) runs option bonus i against
// story subject i and passes a player-class subject as `eOtherPlayer`;
// `Player.doBonus` creates the units for `pOtherPlayer ?? this`
// (PlayerBonus.cs:5041). So a grant on a player-class subject other than
// SUBJECT_PLAYER_US goes to another player and is left out. That excludes
// EVENTSTORY_KUSH_CONTACT_EGYPT, whose grant sits on SUBJECT_PLAYER_THEM.
//
// TWO OPTION FORMS. A story lists its options as `aeOptions` naming
// eventOption entries, or defines them inline under `<EventOptions>` with
// `<SubjectBonuses>` pairs keyed by subject index or `<Subject alias>`.
// `InfoEventStory.ReadOptions` (InfoBase.cs:2933) names an inline option
// EVENTOPTION_<story without EVENTSTORY_>_<n>, and that is the name the save's
// option sets record. It reads inline options only when `aeOptions` is empty.
// Several pairs on one subject become one container bonus whose `aeBonuses`
// are those bonuses (`InfoEventOption.ReadNewSyntax`, InfoBase.cs:2469).
//
// UNIT CLASS. An `aiBonusUnits` grant names a BONUSUNITCLASS_*.
// `Player.doBonus` (PlayerBonus.cs:8842) resolves it to a unit with
// `Player.getBonusUnitType` (PlayerBonus.cs:9097) when the player chooses the
// option. The save does not record the unit, so such an option carries the
// class and a null unit. BONUS_UNIT_CLASSES lists each granted class's
// `<aiBonusUnit>` units in XML order, the order `getBonusUnitType` walks them
// in, and the parser resolves the class from them.
//
// TITLES. A title can carry link(ZTYPE[,N]) markup ("link(CONCEPT_MERCENARY)
// link(UNIT_CHARIOT,2)"), resolved by resolveTextMarkup as the goal names
// are, except that a link reads form N of the entity's own TEXT_<zType> text
// ("Axeman~an Axeman~Axemen") where there is one, so "Mercenary Axemen" is not
// pluralized as "Axemans". A title can also carry {TEXT_*} references to
// another key, expanded here. A title left with a runtime variable
// ("{RELIGION-1,1} Mercenaries") takes the formatted zType. Titles are not
// unique: the nation sales share "Mutual Benefit?" and the tribe sales "An
// Offer We May Not Want To Refuse...".
//
// SOURCES (local-only, via the Reference/ symlink resolved by paths.ts):
//   Reference/XML/Infos/eventStory*.xml  — aeSubjects / Subjects, aeOptions /
//                                          EventOptions, Name.
//   Reference/XML/Infos/eventOption*.xml — aeBonuses, per subject index.
//   Reference/XML/Infos/bonus*.xml       — bMercenaryUnit, aiUnits,
//                                          aiBonusUnits, aeBonuses.
//   Reference/XML/Infos/subject.xml      — each subject's Class.
//   Reference/XML/Infos/bonusUnitClass.xml — aiBonusUnit.
//   Reference/XML/Infos/text-*.xml       — the titles.
//
// The bake fails on an accept option with more than one grant, which no option
// has today: the table carries one unit or class per option. It also fails on
// a title, a {TEXT_*} reference or a link target with no English text, and on
// a granted class with no units.
//
// OUTPUT, checked in and self-contained (no .bake/ sidecar, no finalize step):
//   src/lib/generated/mercenary-events.ts — the table, and the units of each
//     class it grants.
//   cloud/src/generated/mercenary-option-count.ts — how many accept options
//     the table lists. The Worker's blob schema bounds mercenary_events by
//     it, as it bounds player_achievements by the achievements bake's count.
//
// Run: npm run bake:mercenary-events

import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { loadEnglishText, loadSplitTable } from "./lib/reference-xml.js";
import { resolveTextMarkup } from "./lib/text-markup.js";
import { writeModule } from "./lib/write-module.js";
import { asArray } from "../src/lib/parser/parse-xml.js";
import { formatEnum } from "../src/lib/utils/formatting.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..");
const OUT_TS = resolve(REPO_ROOT, "src/lib/generated/mercenary-events.ts");
const COUNT_TS = resolve(
	REPO_ROOT,
	"cloud/src/generated/mercenary-option-count.ts",
);

// fast-xml-parser yields one child as a bare value and several as an array.
type OneOrMany<T> = T | T[] | undefined;

// With attributes kept, an element that has one reads as `{ "#text", "@_…" }`.
type XmlText = string | { "#text"?: string };
const textOf = (x: XmlText | undefined): string =>
	x == null ? "" : typeof x === "string" ? x : (x["#text"] ?? "");

interface ZValueList {
	zValue?: OneOrMany<XmlText>;
}
const zValues = (list: ZValueList | "" | undefined): string[] =>
	list ? asArray(list.zValue).map((v) => textOf(v).trim()) : [];

interface Pair {
	zIndex?: string;
	iValue?: string;
	First?: XmlText;
	Second?: XmlText;
}
interface PairList {
	Pair?: OneOrMany<Pair>;
}
const pairs = (list: PairList | "" | undefined): Pair[] =>
	list ? asArray(list.Pair) : [];

interface InlineOption {
	aeBonuses?: ZValueList | "";
	SubjectBonuses?: PairList | "";
}
interface StoryEntry {
	zType?: string;
	Name?: XmlText;
	aeSubjects?: ZValueList | "";
	Subjects?: { Subject?: OneOrMany<{ Type?: XmlText; "@_alias"?: string }> };
	aeOptions?: ZValueList | "";
	EventOptions?: { EventOption?: OneOrMany<InlineOption> };
}
interface OptionEntry {
	zType?: string;
	aeBonuses?: ZValueList | "";
}
interface BonusEntry {
	zType?: string;
	bMercenaryUnit?: string;
	aiUnits?: PairList | "";
	aiBonusUnits?: PairList | "";
	aeBonuses?: ZValueList | "";
}
interface SubjectEntry {
	zType?: string;
	Class?: string;
}
interface BonusUnitClassEntry {
	zType?: string;
	aiBonusUnit?: PairList | "";
}

interface Grant {
	unit_type: string | null;
	unit_class: string | null;
	units: number;
}
interface AcceptOption extends Grant {
	option: string;
}

// One option: its zType and its bonus at each subject index. An empty string
// is no bonus at that index; several bonuses on one index are the container an
// inline option builds.
interface OptionBonuses {
	option: string;
	bonuses: string[][];
}

async function main(): Promise<void> {
	const [stories, options, bonuses, subjects, unitClasses, text] =
		await Promise.all([
			loadSplitTable<StoryEntry>("eventStory", { attributes: true }),
			loadSplitTable<OptionEntry>("eventOption"),
			loadSplitTable<BonusEntry>("bonus"),
			loadSplitTable<SubjectEntry>("subject"),
			loadSplitTable<BonusUnitClassEntry>("bonusUnitClass"),
			loadEnglishText(),
		]);

	// The mercenary grants a bonus makes, following nested `aeBonuses` as
	// `Player.doBonus` (PlayerBonus.cs:4960) does.
	function grantsOf(bonus: string, seen = new Set<string>()): Grant[] {
		const entry = bonuses.get(bonus);
		if (!entry || seen.has(bonus)) return [];
		seen.add(bonus);
		const out: Grant[] = [];
		if (entry.bMercenaryUnit === "1") {
			for (const p of pairs(entry.aiUnits)) {
				out.push({
					unit_type: p.zIndex ?? null,
					unit_class: null,
					units: Number(p.iValue),
				});
			}
			for (const p of pairs(entry.aiBonusUnits)) {
				out.push({
					unit_type: null,
					unit_class: p.zIndex ?? null,
					units: Number(p.iValue),
				});
			}
		}
		for (const child of zValues(entry.aeBonuses)) {
			if (child) out.push(...grantsOf(child, seen));
		}
		return out;
	}

	function optionsOf(zType: string, story: StoryEntry): OptionBonuses[] {
		const listed = zValues(story.aeOptions).filter(Boolean);
		if (listed.length > 0) {
			return listed.map((option) => ({
				option,
				bonuses: zValues(options.get(option)?.aeBonuses).map((b) =>
					b ? [b] : [],
				),
			}));
		}
		const aliases = new Map<string, number>();
		asArray(story.Subjects?.Subject).forEach((s, i) => {
			if (s["@_alias"]) aliases.set(s["@_alias"], i);
		});
		const prefix = zType.replace("EVENTSTORY", "EVENTOPTION");
		return asArray(story.EventOptions?.EventOption).map((eo, n) => {
			const option = `${prefix}_${n}`;
			const direct = zValues(eo.aeBonuses);
			if (direct.length > 0) {
				return { option, bonuses: direct.map((b) => (b ? [b] : [])) };
			}
			const byIndex: string[][] = [];
			for (const p of pairs(eo.SubjectBonuses)) {
				const target = textOf(p.First).trim();
				const index = /^\d+$/.test(target)
					? Number(target)
					: (aliases.get(target) ?? -1);
				if (index < 0) {
					throw new Error(
						`bake-mercenary-events: ${option} names unknown subject ${target}`,
					);
				}
				(byIndex[index] ??= []).push(textOf(p.Second).trim());
			}
			return {
				option,
				bonuses: Array.from(byIndex, (b) => b ?? []),
			};
		});
	}

	function subjectsOf(story: StoryEntry): string[] {
		const listed = zValues(story.aeSubjects);
		if (listed.length > 0) return listed;
		return asArray(story.Subjects?.Subject).map((s) => textOf(s.Type).trim());
	}

	// Form N of a linked entity's own text. A link to an entity with no text
	// in that form fails the bake rather than shipping the formatted zType.
	const linkText = (zType: string, form: number): string => {
		const name = text.get(`TEXT_${zType}`)?.split("~")[form]?.trim();
		if (!name) {
			throw new Error(
				`bake-mercenary-events: a title links to ${zType} in form ${form}, ` +
					"which has no English text",
			);
		}
		return name;
	};

	// {TEXT_*} expanded through the text table, then link()/icon() resolved. A
	// title key or a {TEXT_*} reference with no text fails the bake. A title
	// still holding another brace token names something the game fills in at
	// runtime ("{RELIGION-1,1} Mercenaries"), so it takes the formatted zType.
	function titleOf(zType: string, story: StoryEntry): string {
		const key = textOf(story.Name).trim();
		let raw = text.get(key);
		if (raw == null) {
			throw new Error(
				`bake-mercenary-events: ${zType}'s title ${key} has no English text`,
			);
		}
		for (let depth = 0; depth < 5 && /\{TEXT_[A-Z0-9_]+\}/.test(raw); depth++) {
			raw = raw.replace(/\{(TEXT_[A-Z0-9_]+)\}/g, (_, ref: string) => {
				const expanded = text.get(ref);
				if (expanded == null) {
					throw new Error(
						`bake-mercenary-events: ${zType}'s title refers to ${ref}, ` +
							"which has no English text",
					);
				}
				return expanded;
			});
		}
		if (/\{TEXT_[A-Z0-9_]+\}/.test(raw)) {
			throw new Error(
				`bake-mercenary-events: ${zType}'s title nests {TEXT_*} more than 5 deep`,
			);
		}
		if (/[{}]/.test(raw)) return formatEnum(zType, "EVENTSTORY_");
		const title = resolveTextMarkup(raw, linkText);
		if (!title) {
			throw new Error(
				`bake-mercenary-events: ${zType}'s title ${key} resolves to nothing`,
			);
		}
		return title;
	}

	const events: Array<{
		zType: string;
		title: string;
		options: AcceptOption[];
	}> = [];
	const excluded: string[] = [];

	for (const [zType, story] of stories) {
		const storySubjects = subjectsOf(story);
		const accept: AcceptOption[] = [];
		let toOtherPlayer = false;
		for (const { option, bonuses: byIndex } of optionsOf(zType, story)) {
			const grants: Grant[] = [];
			byIndex.forEach((list, i) => {
				const found = list.flatMap((b) => grantsOf(b));
				if (found.length === 0) return;
				const subject = storySubjects[i];
				const subjectClass = subjects.get(subject)?.Class;
				if (
					subjectClass === "SUBJECTCLASS_PLAYER" &&
					subject !== "SUBJECT_PLAYER_US"
				) {
					toOtherPlayer = true;
					return;
				}
				grants.push(...found);
			});
			if (grants.length === 0) continue;
			if (grants.length > 1) {
				throw new Error(
					`bake-mercenary-events: ${option} grants ${grants.length} units or classes; the table holds one per option`,
				);
			}
			accept.push({ option, ...grants[0] });
		}
		if (accept.length > 0) {
			events.push({ zType, title: titleOf(zType, story), options: accept });
		} else if (toOtherPlayer) {
			excluded.push(zType);
		}
	}

	events.sort((a, b) => (a.zType < b.zType ? -1 : a.zType > b.zType ? 1 : 0));

	// Each granted class's units, with the priority getBonusUnitType compares.
	const grantedClasses = [
		...new Set(
			events.flatMap((e) =>
				e.options.flatMap((o) => (o.unit_class ? [o.unit_class] : [])),
			),
		),
	].sort();
	const classUnits = grantedClasses.map((unitClass) => {
		const units = pairs(unitClasses.get(unitClass)?.aiBonusUnit).map((p) => ({
			unit_type: p.zIndex ?? "",
			priority: Number(p.iValue),
		}));
		if (units.length === 0 || units.some((u) => !u.unit_type)) {
			throw new Error(
				`bake-mercenary-events: ${unitClass} lists no units in bonusUnitClass.xml`,
			);
		}
		return { unitClass, units };
	});

	const lines: string[] = [
		"// AUTO-GENERATED by scripts/bake-mercenary-events.ts from Reference/XML/Infos",
		"// (eventStory*.xml, eventOption*.xml, bonus*.xml, subject.xml,",
		"// bonusUnitClass.xml, text-*.xml).",
		"// Do not edit by hand — re-run `npm run bake:mercenary-events`.",
		"//",
		"// Every event story with an option that grants the chooser units through a",
		"// bonus flagged <bMercenaryUnit>, keyed by its zType. `title` is the English",
		"// title, which several events share. `options` are its accept options, in the",
		"// story's option order: the unit granted (`unit_type`), or the BONUSUNITCLASS_*",
		"// the game resolves to a unit when the player chooses the option",
		"// (`unit_class`, listed in BONUS_UNIT_CLASSES), and how many (`units`).",
		"",
		"export interface MercenaryAcceptOption {",
		"\toption: string;",
		"\tunit_type: string | null;",
		"\tunit_class: string | null;",
		"\tunits: number;",
		"}",
		"",
		"export interface MercenaryEventDef {",
		"\ttitle: string;",
		"\toptions: readonly MercenaryAcceptOption[];",
		"}",
		"",
		"export const MERCENARY_EVENTS: Readonly<Record<string, MercenaryEventDef>> = {",
		...events.map(
			(e) =>
				`\t${e.zType}: ${JSON.stringify({ title: e.title, options: e.options })},`,
		),
		"};",
		"",
		"// The units each BONUSUNITCLASS_* above can resolve to: its <aiBonusUnit>",
		"// list from bonusUnitClass.xml, in XML order, with the priority",
		"// Player.getBonusUnitType compares.",
		"",
		"export interface BonusUnitClassUnit {",
		"\tunit_type: string;",
		"\tpriority: number;",
		"}",
		"",
		"export const BONUS_UNIT_CLASSES: Readonly<",
		"\tRecord<string, readonly BonusUnitClassUnit[]>",
		"> = {",
		...classUnits.map((c) => `\t${c.unitClass}: ${JSON.stringify(c.units)},`),
		"};",
		"",
	];

	const wroteTable = await writeModule(OUT_TS, lines);

	const optionCount = events.reduce((n, e) => n + e.options.length, 0);
	const wroteCount = await writeModule(COUNT_TS, [
		"// AUTO-GENERATED by scripts/bake-mercenary-events.ts. Do not edit.",
		"// Run `npm run bake:mercenary-events` to refresh from Reference/XML.",
		"",
		"// How many accept options MERCENARY_EVENTS",
		"// (src/lib/generated/mercenary-events.ts) lists, over all its events.",
		`export const MERCENARY_OPTION_COUNT = ${optionCount};`,
		"",
	]);

	console.log(
		`bake-mercenary-events: ${events.length} events, ${optionCount} accept options, ${classUnits.length} unit classes` +
			` (excluded, granting to another player: ${excluded.join(", ") || "none"})` +
			` → mercenary-events.ts${wroteTable ? "" : " unchanged"},` +
			` mercenary-option-count.ts${wroteCount ? "" : " unchanged"}`,
	);
}

await main();
