// Bake the loose 2D sprite PNGs that the runtime serves directly from
// /sprites/<category>/<name>.<hash>.png. These don't get packed into atlases
// — they ship as individual files under static/sprites/, content-hashed by
// their own bytes for safe long-cache HTTP serving.
//
// SOURCES (all under <pinacotheca>/extracted/sprites/):
//   crests/, techs/, laws/, religions/,          → category dir minus __ICON
//   yields/, projects/, theology/                  glyph siblings (see below)
//   traits/ (2nd pass)                           → traits-trimmed/ content-
//                                                  trimmed+squared, rail only
//   units/                                       → UNIT_*.png minus UNIT_3D_*,
//                                                  incl. UNIT_*__ICON glyphs
//   resources/                                   → RESOURCE_*.png minus the
//                                                  RESOURCE_3D_* map renders
//   portraits/ (+ other/)                        → every ADULT portrait, keyed
//                                                  by portrait zType (see below)
//   improvements/IMPROVEMENT_FINISHED.png        → icons/IMPROVEMENT_FINISHED.png
//   other/Cycle_Military_Normal.png              → icons/MILITARY.png
//   other/VICTORY_Normal.png                     → icons/VICTORY_NORMAL.png
//   other/VICTORY_Highlighted.png                → icons/VICTORY_HIGHLIGHTED.png
//   other/MAP_OVERVIEW_Normal.png                → icons/MAP_OVERVIEW.png
//   other/Cycle_Normal_EndTurn.png               → icons/TURN.png
//   other/STATS_Normal.png                       → icons/STATS.png
//   other/GAME_HELP.png                          → icons/GAME_HELP.png
//   other/MultiplayerLogo.png                    → icons/MULTIPLAYER.png
//   events_images/TURN_SUMMARY_PLAYER_DIPLOMACY.png → icons/PLAYER_DIPLOMACY.png
//   missions/MISSION_REMOVE_HERESY.png           → icons/MISSION_REMOVE_HERESY.png
//   city/CITY_FOUNDED.png                        → icons/CITY_FOUNDED.png
//   achievements/ACHIEVEMENT_WIN.png             → icons/ACHIEVEMENT_WIN.png
//   achievements/ACHIEVEMENT.png                 → icons/ACHIEVEMENT.png
//   other/PENDING_CRITICAL.png                   → icons/PENDING_CRITICAL.png
//   tools/TOOL_SETTINGS.png                      → icons/TOOL_SETTINGS.png
//   other/GOAL_STARTED.png                       → icons/GOAL_STARTED.png
//   other/GOAL_FAILED.png                        → icons/GOAL_FAILED.png
//   mods/dynamic-unit/sprites/EFFECTUNIT_ENLIST_ICON.png → icons/EFFECTUNIT_ENLIST_ICON.png
//   events_images/UI_HUD_Icon_Replay.png         → icons/REPLAY.png
//   events_images/tab-tribes_normal.png          → icons/TRIBES.png
//   events_images/tab-relationships-normal.png   → icons/RELATIONSHIPS.png
//   events_images/tab-characters_normal.png      → icons/CHARACTERS.png
//   events_images/Icon_Attack.png                → icons/ATTACK.png
//   events_images/Icon_Defense.png               → icons/DEFENSE.png
//   unit_effects/ + unit_traits/ + other/        → effect-units/, keyed by
//                                                  effectUnit.xml's zIconName
//
// EFFECT UNITS also read the Reference XML, for the same reason portraits do:
// the art is named by the effect unit's <zIconName>, which is not its zType for
// 47 of the 134 entries a unit can carry (EFFECTUNIT_MELEE → UNITTRAIT_MELEE,
// EFFECTUNIT_PROMOTABLE → EFFECTUNIT_AGGRESSOR), and the names cross three
// pinacotheca dirs — of the 144 distinct icon names in effectUnit.xml, 125 are
// in unit_effects/, 14 in unit_traits/ and 3 in other/. So the category is
// keyed by the ICON name rather than the zType, and the zType→icon map is
// baked beside the table that needs it (scripts/bake-effect-units.ts emits it
// as each row's `icon`). Two icon names ship no art at all — the two halves of
// EFFECTPLAYER_NAVAL_DETRACTOR_LEADER, which carry no <zIconName> and have no
// file under their own zType — and are reported in the summary.
//
// PORTRAITS also read the OW Reference XML (Reference/XML/Infos/
// characterPortrait*.xml) — like bake-improvements, this baker needs BOTH a
// pinacotheca checkout and a Reference/XML tree. A save stores a character's
// portrait as a zType (CHARACTER_PORTRAIT_<base>), which is NOT always the art
// filename: e.g. CHARACTER_PORTRAIT_ROMAN_LEADER_MALE_06 → art ROME_LEADER_
// MALE_06 (ROMAN vs ROME), and one Hittite portrait → lowercase Hittite_* art.
// The zType→art mapping is the entry's <azAgeGroupSpriteNames> (per age group),
// so we key the manifest by zType base and the runtime's strip-prefix lookup
// resolves every portrait id the game can emit. Every zType with ADULT art
// earns a key, not just the NATION_LEADER_* sets: a reigning ruler can wear a
// historical person's portrait (CHARACTER_PORTRAIT_DARIUS_I → art
// HISTORICAL_PERSON_DARIUS_I), one of the ethnic sets (SCYTHIAN_FEMALE_04), or
// a named one-off (PIEFACE → HISTORICAL_PERSON_JESTER). 12 of the 149 reigning
// rulers across test-data/saves/ wear one, which is what takes that corpus
// from 135 resolved portraits to 147. Two of the art names land outside
// portraits/ — ANIMAL_PORTRAIT_HORSE (Incitatus, a horse a save really can
// seat on the throne) and HISTORICAL_PERRSON_KANISHKA, whose typo is the
// game's own and identical in the zValue and the filename, so it needs no
// correction — both in other/, which is why art resolution walks two dirs.
//
// OUTPUT:
//   static/sprites/<category>/<basename>.<hash>.png
//   static/sprites/.bake-info.json   (pinacotheca version + bakedAt stamp)
//   .bake/sprite-manifest.json       (registered for build-manifests.ts)
//
// Each target category dir is wiped and repopulated per run, so this is
// idempotent — running it twice produces identical bytes (and identical
// hashes, so the generated TS module is byte-stable).
//
// Run: npm run bake:sprites

import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

import sharp from "sharp";
import { XMLParser } from "fast-xml-parser";

import {
	readPinacothecaVersion,
	writeSpriteSidecar,
	type SpriteSidecar,
} from "./lib/atlas-bake.js";
import { resolvePinacotheca, resolveReferenceXml } from "./lib/paths.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REPO_ROOT = resolve(__dirname, "..");
const PINACOTHECA_ROOT = resolvePinacotheca();
const PINACOTHECA_SPRITES = resolve(PINACOTHECA_ROOT, "extracted/sprites");
const PINACOTHECA_PYPROJECT = resolve(PINACOTHECA_ROOT, "pyproject.toml");
const SPRITES_OUT = resolve(REPO_ROOT, "static/sprites");

// Categories that mirror Pinacotheca's extracted/sprites/<dir>/ 1:1.
const MIRROR_CATEGORIES = [
	"crests",
	"techs",
	"laws",
	"religions",
	"yields",
	// Leader-archetype icons (TRAIT_SCHOLAR, TRAIT_HERO, …). The save records a
	// character's archetype as a TRAIT_<X>_ARCHETYPE trait; the icon drops the
	// _ARCHETYPE suffix. Powers the Leaders-tab succession chips.
	"traits",
	// City-project icons, named by the project's <zIcon> rather than its zType —
	// most projects share the two, but tiers point at the tier-1 art and a few
	// borrow another project's, so the runtime resolves through PROJECT_ICON
	// (baked by bake-project-icons.ts). Powers the Economy tab's project panels.
	"projects",
	// Theology icons. theology.xml's <zIconName> matches the zType for every
	// entry, so the plain category/enumValue lookup resolves them. Powers the
	// theology rows in the Techs tab's science breakdown (Gnosticism, Dualism).
	"theology",
] as const;

// Pinacotheca's units/ holds the 2D portrait icons (UNIT_*.png), the 3D
// renders (UNIT_3D_*.png), and — co-named alongside each portrait — the small
// white flag glyph shown on in-game unit flags (UNIT_*__ICON.png). We bake the
// portraits and the __ICON glyphs (both keyed under this one category); the
// runtime resolves the glyph via `units/<name>__ICON` for the Military rail's
// unit markers and the portrait via `units/<name>` for tech fallbacks. Only the
// 3D variants are dropped.
const UNITS_CATEGORY = "units";

// improvements/ likewise mixes the 2D icons (IMPROVEMENT_<NAME>.png, named by
// the improvement's zIconName) with per-nation 3D renders
// (IMPROVEMENT_3D_*.png + sidecar .json) — only the 2D set is baked.
// specialists/ holds one class-level icon per specialist line
// (SPECIALIST_POET.png — tiers share it) plus a lowercase border overlay
// that isn't an icon.
// resources/ mixes the 2D icons (RESOURCE_HORSE.png) with the 3D map-tile
// renders (RESOURCE_3D_*.png + sidecar .json) the resource atlas is packed
// from — only the 2D set is baked, for the three import projects whose
// <zIcon> names a resource (PROJECT_IMPORT_CAMEL → RESOURCE_CAMEL).
const IMPROVEMENTS_CATEGORY = "improvements";
const SPECIALISTS_CATEGORY = "specialists";
const RESOURCES_CATEGORY = "resources";

// Pinacotheca ships a co-named white flag glyph (UNIT_ARCHER__ICON.png) beside
// each full-art tile across units/, crests/, religions/, traits/, … Only units
// bakes its glyphs today — the Military rail's unit markers are the sole glyph
// consumer — so every other category filters these out, keeping the manifest to
// sprites something actually reads. Add a glyph consumer before baking a
// category's __ICON set.
const isGlyphSibling = (filename: string): boolean =>
	filename.endsWith("__ICON.png");

// Three icons sourced from disparate Pinacotheca subdirs, with renames where
// the runtime expects a different name than Pinacotheca emits.
interface IconMapping {
	readonly source: string; // relative to extracted/sprites/
	readonly target: string; // filename under static/sprites/icons/ (with .png suffix)
	// Trim the transparent border to the glyph's content bounds (same
	// treatment as traits-trimmed) — for sources whose glyph floats small
	// inside a padded canvas and would be illegible at chip size.
	readonly trim?: number; // sharp trim threshold
	// Pad out to a centered square (the traits-trimmed treatment) — for sources
	// whose art is markedly non-square and would be stretched by SpriteIcon's
	// square render box.
	readonly square?: boolean;
}
const ICON_MAPPINGS: readonly IconMapping[] = [
	{
		source: "improvements/IMPROVEMENT_FINISHED.png",
		target: "IMPROVEMENT_FINISHED.png",
	},
	{
		source: "other/Cycle_Military_Normal.png",
		target: "MILITARY.png",
	},
	{
		source: "other/VICTORY_Normal.png",
		target: "VICTORY_NORMAL.png",
	},
	// The laurels beside the tournament panel's title on home.
	{
		source: "other/VICTORY_Highlighted.png",
		target: "VICTORY_HIGHLIGHTED.png",
	},
	{
		source: "other/MAP_OVERVIEW_Normal.png",
		target: "MAP_OVERVIEW.png",
	},
	// The game's golden-scales laws glyph — marks law-unlocking techs on the
	// tech timeline. The Highlighted variant (Normal is too dark to read at
	// chip size on the app's dark surfaces), trimmed so the scales fill the
	// render box instead of floating inside the source's padding.
	{
		source: "other/LAWS_Highlighted.png",
		target: "LAWS.png",
		trim: 120,
	},
	{
		source: "other/Cycle_Normal_EndTurn.png",
		target: "TURN.png",
	},
	{
		source: "achievements/ACHIEVEMENT_WIN.png",
		target: "ACHIEVEMENT_WIN.png",
	},
	// Tournament header hero icons: champion trophy, active-state pulse, and
	// setup gear (see TournamentHeader.svelte).
	{ source: "achievements/ACHIEVEMENT.png", target: "ACHIEVEMENT.png" },
	{ source: "other/PENDING_CRITICAL.png", target: "PENDING_CRITICAL.png" },
	{ source: "tools/TOOL_SETTINGS.png", target: "TOOL_SETTINGS.png" },
	{ source: "other/GOAL_STARTED.png", target: "GOAL_STARTED.png" },
	// Failed-ambition marker in the Leaders-tab detail panel (replaces the
	// generic ambition glyph when a goal's failed_turn is set).
	{ source: "other/GOAL_FAILED.png", target: "GOAL_FAILED.png" },
	{
		source: "city/CITY_FOUNDED.png",
		target: "CITY_FOUNDED.png",
	},
	{
		source: "other/STATS_Normal.png",
		target: "STATS.png",
	},
	// Generic laws / techs glyphs for the Military-tab event rail: every law
	// change and unit-tech unlock shows one of these single icons (the specifics
	// are in the hover tooltip) instead of a distinct per-law / per-tech icon.
	{ source: "other/LAWS_Normal.png", target: "LAWS_Normal.png" },
	{ source: "other/TECHS_Normal.png", target: "TECHS_Normal.png" },
	{
		source: "other/GAME_HELP.png",
		target: "GAME_HELP.png",
	},
	{
		source: "other/MultiplayerLogo.png",
		target: "MULTIPLAYER.png",
	},
	{
		source: "events_images/TURN_SUMMARY_PLAYER_DIPLOMACY.png",
		target: "PLAYER_DIPLOMACY.png",
	},
	// The one mission glyph a project names: the six PROJECT_SUPPRESS_DISSENT_*
	// projects all point their <zIcon> at it. One file rather than a mirrored
	// missions/ category, since nothing else here draws a mission.
	{
		source: "missions/MISSION_REMOVE_HERESY.png",
		target: "MISSION_REMOVE_HERESY.png",
	},
	// City culture-level icons (used by the Cities-tab Culture column). Names
	// match the culture.xml zIconName values; copied 1:1 from other/.
	{ source: "other/CULTURE_WEAK.png", target: "CULTURE_WEAK.png" },
	{ source: "other/CULTURE_DEVELOPING.png", target: "CULTURE_DEVELOPING.png" },
	{ source: "other/CULTURE_STRONG.png", target: "CULTURE_STRONG.png" },
	{ source: "other/CULTURE_LEGENDARY.png", target: "CULTURE_LEGENDARY.png" },
	// Unclaimed-slot stand-in for tournament player avatars (see
	// PlayerAvatar.svelte): shown in front of a slot's name when no logged-in
	// user has claimed it yet, so there's no Discord avatar to display.
	{
		source: "mods/dynamic-unit/sprites/EFFECTUNIT_ENLIST_ICON.png",
		target: "EFFECTUNIT_ENLIST_ICON.png",
	},
	// Leaders-tab detail panel: the four character ratings (shown next to each
	// rating value) and the ambition marker (replaces the checkbox glyph).
	{ source: "other/RATING_WISDOM.png", target: "RATING_WISDOM.png" },
	{ source: "other/RATING_CHARISMA.png", target: "RATING_CHARISMA.png" },
	{ source: "other/RATING_COURAGE.png", target: "RATING_COURAGE.png" },
	{ source: "other/RATING_DISCIPLINE.png", target: "RATING_DISCIPLINE.png" },
	{
		source: "events_images/TURN_SUMMARY_AMBITION.png",
		target: "TURN_SUMMARY_AMBITION.png",
	},
	// The game's replay glyph — marks the link from a tournament match to the
	// uploaded save's game page (see MatchTable.svelte's game column).
	{ source: "events_images/UI_HUD_Icon_Replay.png", target: "REPLAY.png" },
	// Home-page panel headers: the game's own tab glyphs, in the Normal (unselected)
	// state, for the nations, families and characters panels of the stats row. The
	// sources are cropped to their content at differing aspect ratios, so each is
	// squared to render at one size beside the others.
	{
		source: "events_images/tab-tribes_normal.png",
		target: "TRIBES.png",
		square: true,
	},
	{
		source: "events_images/tab-relationships-normal.png",
		target: "RELATIONSHIPS.png",
		square: true,
	},
	{
		source: "events_images/tab-characters_normal.png",
		target: "CHARACTERS.png",
		square: true,
	},
	// The game's own attack and defense glyphs, which the unit card's stat
	// strip puts beside each number the way TOOLTIP_UNIT does
	// (Reference/XML/UI/includes/tooltips-game.xml:270). These are the
	// HUDIconTypes the help text spells as `icon(ATTACK)` / `icon(DEFENSE)`,
	// so the manifest keys carry those names rather than the filenames'.
	{ source: "events_images/Icon_Attack.png", target: "ATTACK.png" },
	{ source: "events_images/Icon_Defense.png", target: "DEFENSE.png" },
];

function contentHash(buf: Buffer): string {
	return createHash("sha256").update(buf).digest("hex").slice(0, 8);
}

async function wipeAndRecreate(dir: string): Promise<void> {
	await rm(dir, { recursive: true, force: true });
	await mkdir(dir, { recursive: true });
}

// Read source PNG, write a content-hashed copy to dst, register in the
// sidecar under "<category>/<basename>" → public URL. `basename` is the
// stem without .png (e.g., "CREST_NATION_EGYPT") so manifest keys mirror
// what callers in helpers.ts construct.
async function bakeOne(
	srcPath: string,
	dstDir: string,
	category: string,
	basename: string,
	sidecar: SpriteSidecar,
): Promise<void> {
	const buf = await readFile(srcPath);
	const hash = contentHash(buf);
	const filename = `${basename}.${hash}.png`;
	await writeFile(resolve(dstDir, filename), buf);
	sidecar[`${category}/${basename}`] = `/sprites/${category}/${filename}`;
}

async function copyMirrorCategory(
	category: string,
	sidecar: SpriteSidecar,
): Promise<number> {
	const src = resolve(PINACOTHECA_SPRITES, category);
	const dst = resolve(SPRITES_OUT, category);
	await wipeAndRecreate(dst);
	const entries = await readdir(src);
	const pngs = entries.filter((f) => f.endsWith(".png") && !isGlyphSibling(f));
	for (const filename of pngs) {
		const basename = filename.slice(0, -".png".length);
		await bakeOne(resolve(src, filename), dst, category, basename, sidecar);
	}
	return pngs.length;
}

// Pad an image out to a centered square (side = its longer edge), so
// SpriteIcon's square render box can't stretch a non-square glyph. A source
// that is already square comes back re-encoded and unchanged.
async function padToSquare(input: Buffer): Promise<Buffer> {
	const image = sharp(input);
	const { width = 0, height = 0 } = await image.metadata();
	const side = Math.max(width, height);
	const padX = side - width;
	const padY = side - height;
	if (padX === 0 && padY === 0) return image.png().toBuffer();
	const left = Math.floor(padX / 2);
	const top = Math.floor(padY / 2);
	return image
		.extend({
			left,
			right: padX - left,
			top,
			bottom: padY - top,
			background: { r: 0, g: 0, b: 0, alpha: 0 },
		})
		.png()
		.toBuffer();
}

// The archetype (trait) glyphs are bare line-art on a transparent field with
// inconsistent padding — e.g. TRAIT_SCHOLAR fills 96% of a 28² box, TRAIT_SCHEMER
// only 75% of a 64² box — so at a fixed render size they read smaller than the
// solid, box-filling law/tech/crest markers on the Military rail, and
// inconsistently versus each other (#85). Trim each glyph to its content bounds,
// then pad back to a centered square so SpriteIcon's square render box can't
// stretch a non-square glyph. Every archetype then fills its box on its long
// axis, so one rail render size makes them uniform. Rail-only; the raw traits/
// set (Leaders-tab succession chips) is left byte-identical.
async function copyTrimmedTraits(sidecar: SpriteSidecar): Promise<number> {
	const src = resolve(PINACOTHECA_SPRITES, "traits");
	const dst = resolve(SPRITES_OUT, "traits-trimmed");
	await wipeAndRecreate(dst);
	const entries = await readdir(src);
	const pngs = entries.filter((f) => f.endsWith(".png") && !isGlyphSibling(f));
	for (const filename of pngs) {
		const basename = filename.slice(0, -".png".length);
		const input = await readFile(resolve(src, filename));
		// Trim the transparent border down to the glyph's content bounds, then
		// pad back to a centered square.
		const trimmed = await sharp(input).trim({ threshold: 10 }).png().toBuffer();
		const buf = await padToSquare(trimmed);
		const hash = contentHash(buf);
		const outName = `${basename}.${hash}.png`;
		await writeFile(resolve(dst, outName), buf);
		sidecar[`traits-trimmed/${basename}`] =
			`/sprites/traits-trimmed/${outName}`;
	}
	return pngs.length;
}

// The 2D improvement / specialist icon sets, filtered from their mixed
// source dirs the same way copyUnits filters out the 3D renders.
async function copyPrefixed(
	sourceDir: string,
	category: string,
	prefix: string,
	exclude: string,
	sidecar: SpriteSidecar,
): Promise<number> {
	const src = resolve(PINACOTHECA_SPRITES, sourceDir);
	const dst = resolve(SPRITES_OUT, category);
	await wipeAndRecreate(dst);
	const entries = await readdir(src);
	const pngs = entries.filter(
		(f) => f.startsWith(prefix) && f.endsWith(".png") && !f.startsWith(exclude),
	);
	for (const filename of pngs) {
		const basename = filename.slice(0, -".png".length);
		await bakeOne(resolve(src, filename), dst, category, basename, sidecar);
	}
	return pngs.length;
}

async function copyUnits(sidecar: SpriteSidecar): Promise<number> {
	const src = resolve(PINACOTHECA_SPRITES, "units");
	const dst = resolve(SPRITES_OUT, UNITS_CATEGORY);
	await wipeAndRecreate(dst);
	const entries = await readdir(src);
	// Keeps both the portraits (UNIT_ARCHER.png) and the co-named flag glyphs
	// (UNIT_ARCHER__ICON.png) — unlike the other categories, units consumes its
	// glyphs (the rail), so they're baked under the same `units/` keys. Only the
	// 3D renders are dropped.
	const pngs = entries.filter(
		(f) =>
			f.startsWith("UNIT_") && f.endsWith(".png") && !f.startsWith("UNIT_3D_"),
	);
	for (const filename of pngs) {
		const basename = filename.slice(0, -".png".length);
		await bakeOne(
			resolve(src, filename),
			dst,
			UNITS_CATEGORY,
			basename,
			sidecar,
		);
	}
	return pngs.length;
}

async function copyIcons(sidecar: SpriteSidecar): Promise<number> {
	const dst = resolve(SPRITES_OUT, "icons");
	await wipeAndRecreate(dst);
	for (const { source, target, trim, square } of ICON_MAPPINGS) {
		const basename = target.slice(0, -".png".length);
		const srcPath = resolve(PINACOTHECA_SPRITES, source);
		if (trim || square) {
			const input = await readFile(srcPath);
			let buf = trim
				? await sharp(input).trim({ threshold: trim }).png().toBuffer()
				: input;
			if (square) buf = await padToSquare(buf);
			const hash = contentHash(buf);
			const outName = `${basename}.${hash}.png`;
			await writeFile(resolve(dst, outName), buf);
			sidecar[`icons/${basename}`] = `/sprites/icons/${outName}`;
		} else {
			await bakeOne(srcPath, dst, "icons", basename, sidecar);
		}
	}
	return ICON_MAPPINGS.length;
}

// ─── Reference XML ───────────────────────────────────────────────────────
//
// Two categories key their art off the game's own tables rather than off the
// filenames: portraits (zType → art) and effect units (zType → icon name).
// Both read Infos files with this one config.
const infosXmlParser = new XMLParser({
	ignoreAttributes: true,
	parseTagValue: false,
	ignoreDeclaration: true,
	ignorePiTags: true,
});

// ─── Effect-unit glyphs ──────────────────────────────────────────────────

// Where an effect unit's art lives: the dirs are tried in this order and the
// first hit wins, which is also how many of each they hold (see the header).
const EFFECT_UNIT_ART_DIRS = ["unit_effects", "unit_traits", "other"];

interface EffectUnitEntry {
	zType?: string;
	zIconName?: string;
}

// Every distinct <zIconName> in effectUnit.xml, falling back to the zType for
// an entry that carries none. Keyed by the icon name, because that is what the
// runtime asks for: `$lib/generated/effect-units` puts the name on each row
// and the card passes it straight through (see SpriteCategory's
// `effect-units`).
async function loadEffectUnitIcons(infosDir: string): Promise<Set<string>> {
	const xml = await readFile(resolve(infosDir, "effectUnit.xml"), "utf-8");
	const parsed = infosXmlParser.parse(xml) as {
		Root?: { Entry?: EffectUnitEntry | EffectUnitEntry[] };
	};
	const entry = parsed.Root?.Entry;
	const entries = Array.isArray(entry) ? entry : entry ? [entry] : [];
	const icons = new Set<string>();
	for (const e of entries) {
		// The template <Entry> at the head of every Infos file has every tag
		// empty, which an empty zType drops.
		const zType = typeof e.zType === "string" ? e.zType.trim() : "";
		if (zType === "") continue;
		const icon = typeof e.zIconName === "string" ? e.zIconName.trim() : "";
		icons.add(icon !== "" ? icon : zType);
	}
	return icons;
}

async function copyEffectUnits(sidecar: SpriteSidecar): Promise<number> {
	const dst = resolve(SPRITES_OUT, "effect-units");
	await wipeAndRecreate(dst);

	const icons = await loadEffectUnitIcons(
		resolve(resolveReferenceXml(), "Infos"),
	);
	let baked = 0;
	const missing: string[] = [];
	for (const icon of [...icons].sort()) {
		const dir = EFFECT_UNIT_ART_DIRS.find((d) =>
			existsSync(resolve(PINACOTHECA_SPRITES, d, `${icon}.png`)),
		);
		if (dir == null) {
			// No art under this name in this pinacotheca build — SpriteIcon
			// renders nothing, which the card's fixed-size slot absorbs.
			missing.push(icon);
			continue;
		}
		await bakeOne(
			resolve(PINACOTHECA_SPRITES, dir, `${icon}.png`),
			dst,
			"effect-units",
			icon,
			sidecar,
		);
		baked += 1;
	}
	if (missing.length > 0) {
		console.log(
			`[sprites] effect-units: ${missing.length} icon name(s) with no art, skipped: ${missing.join(", ")}`,
		);
	}
	return baked;
}

// Display size for leader portraits. Sources are 256×256; the Leaders-tab
// detail panel shows them small, so 128px is a comfortable ~2× for sharpness
// while keeping each webp tiny. Bump here if a larger portrait surface appears.
const PORTRAIT_SIZE = 128;

// The age variant we ship — a reigning ruler's natural look. Each portrait
// zType lists one art sprite per age group; we take this one.
const PORTRAIT_AGE_GROUP = "CHARACTER_AGE_GROUP_ADULT";

interface PortraitAgePair {
	zIndex?: string;
	zValue?: string;
}
interface PortraitEntry {
	zType?: string;
	azAgeGroupSpriteNames?:
		{ Pair?: PortraitAgePair | PortraitAgePair[] } | string;
}

// The portrait-definition files: the base table plus hyphenated DLC variants
// (characterPortrait-eoti.xml, …). Deliberately NOT the camelCase siblings
// (characterPortraitOpinion.xml, …FeaturePoints, …AgeInterpolation), which key
// unrelated data and carry no <azAgeGroupSpriteNames>.
function isPortraitDefFile(name: string): boolean {
	return (
		name === "characterPortrait.xml" || /^characterPortrait-.*\.xml$/.test(name)
	);
}

// Map every portrait zType (CHARACTER_PORTRAIT_ stripped) → its ADULT-age art
// sprite name, from the Reference XML. Base file loads first so DLC files
// override by zType. This is the bridge that lets us key the manifest by the
// zType a save actually stores, instead of assuming it equals the art filename.
async function loadPortraitArt(infosDir: string): Promise<Map<string, string>> {
	const defFiles = (await readdir(infosDir)).filter(isPortraitDefFile);
	const ordered = [
		...defFiles.filter((f) => f === "characterPortrait.xml"),
		...defFiles.filter((f) => f !== "characterPortrait.xml").sort(),
	];

	const artByZType = new Map<string, string>();
	for (const file of ordered) {
		const xml = await readFile(resolve(infosDir, file), "utf-8");
		const parsed = infosXmlParser.parse(xml) as {
			Root?: { Entry?: PortraitEntry | PortraitEntry[] };
		};
		const entry = parsed.Root?.Entry;
		const entries = Array.isArray(entry) ? entry : entry ? [entry] : [];
		for (const e of entries) {
			const zType = e.zType;
			if (!zType) continue;
			const group = e.azAgeGroupSpriteNames;
			if (!group || typeof group === "string") continue;
			const pairs = Array.isArray(group.Pair)
				? group.Pair
				: group.Pair
					? [group.Pair]
					: [];
			const adult = pairs.find((p) => p.zIndex === PORTRAIT_AGE_GROUP)?.zValue;
			if (!adult) continue;
			artByZType.set(zType.replace(/^CHARACTER_PORTRAIT_/, ""), adult);
		}
	}
	return artByZType;
}

// Where a portrait's art file lives: portraits/ holds all but two of them (see
// the header), so the dirs are tried in that order and the first hit wins.
const PORTRAIT_ART_DIRS = ["portraits", "other"];

function findPortraitArt(artName: string): string | null {
	for (const dir of PORTRAIT_ART_DIRS) {
		const path = resolve(PINACOTHECA_SPRITES, dir, `${artName}.png`);
		if (existsSync(path)) return path;
	}
	return null;
}

// Downscale + re-encode an art PNG to webp, content-hash the *output* bytes, and
// write it. Returns the public URL. `stem` names the file (the art sprite name).
async function bakePortrait(
	srcPath: string,
	dstDir: string,
	stem: string,
): Promise<string> {
	const png = await readFile(srcPath);
	const webp = await sharp(png)
		.resize(PORTRAIT_SIZE, PORTRAIT_SIZE)
		.webp({ quality: 80 })
		.toBuffer();
	const hash = contentHash(webp);
	const filename = `${stem}.${hash}.webp`;
	await writeFile(resolve(dstDir, filename), webp);
	return `/sprites/portraits/${filename}`;
}

// Loose webp files (like units/crests), NOT a packed atlas — a game page must
// download only the handful of portraits it references, never all ~660.
// Keyed by portrait zType (resolved through the Reference XML, above), so e.g.
// CHARACTER_PORTRAIT_ROMAN_LEADER_MALE_06 resolves to the ROME_* art it names.
async function copyPortraits(sidecar: SpriteSidecar): Promise<number> {
	const dst = resolve(SPRITES_OUT, "portraits");
	await wipeAndRecreate(dst);

	const artByZType = await loadPortraitArt(
		resolve(resolveReferenceXml(), "Infos"),
	);

	// Several zTypes can name the same art sprite — encode each art file once
	// (cache by name) but register a manifest key per zType.
	const urlByArt = new Map<string, string>();
	let baked = 0;
	const missing: string[] = [];
	for (const [zBase, artName] of artByZType) {
		let url = urlByArt.get(artName);
		if (url == null) {
			const srcPath = findPortraitArt(artName);
			if (srcPath == null) {
				// zType names art not present in this pinacotheca build — skip it;
				// the runtime falls back to no portrait. Reported in the summary.
				missing.push(artName);
				continue;
			}
			url = await bakePortrait(srcPath, dst, artName);
			urlByArt.set(artName, url);
			baked += 1;
		}
		sidecar[`portraits/${zBase}`] = url;
	}
	if (missing.length > 0) {
		const uniq = [...new Set(missing)].sort();
		console.log(
			`[sprites] portraits: ${uniq.length} art file(s) missing from pinacotheca, skipped: ${uniq.slice(0, 8).join(", ")}${uniq.length > 8 ? " …" : ""}`,
		);
	}
	return baked;
}

async function main(): Promise<void> {
	const pinacothecaVersion = await readPinacothecaVersion(
		PINACOTHECA_PYPROJECT,
	);
	const bakedAt = new Date().toISOString();
	console.log(
		`[sprites] pinacotheca ${pinacothecaVersion}, baked at ${bakedAt}`,
	);

	await mkdir(SPRITES_OUT, { recursive: true });

	// All sprite-bake outputs are owned by this script, so the sidecar is
	// rewritten wholesale rather than read-merged. (Atlas bakes use
	// updateAtlasSidecar() because multiple scripts contribute to the atlas
	// sidecar.)
	const sidecar: SpriteSidecar = {};
	const counts: Record<string, number> = {};

	for (const cat of MIRROR_CATEGORIES) {
		counts[cat] = await copyMirrorCategory(cat, sidecar);
	}
	counts["traits-trimmed"] = await copyTrimmedTraits(sidecar);
	counts[UNITS_CATEGORY] = await copyUnits(sidecar);
	counts[IMPROVEMENTS_CATEGORY] = await copyPrefixed(
		"improvements",
		IMPROVEMENTS_CATEGORY,
		"IMPROVEMENT_",
		"IMPROVEMENT_3D_",
		sidecar,
	);
	counts[SPECIALISTS_CATEGORY] = await copyPrefixed(
		"specialists",
		SPECIALISTS_CATEGORY,
		"SPECIALIST_",
		"SPECIALIST_3D_",
		sidecar,
	);
	counts[RESOURCES_CATEGORY] = await copyPrefixed(
		"resources",
		RESOURCES_CATEGORY,
		"RESOURCE_",
		"RESOURCE_3D_",
		sidecar,
	);
	counts.icons = await copyIcons(sidecar);
	counts["effect-units"] = await copyEffectUnits(sidecar);
	counts.portraits = await copyPortraits(sidecar);

	// Sort keys so the resulting JSON is deterministic across runs.
	const sortedSidecar: SpriteSidecar = {};
	for (const key of Object.keys(sidecar).sort()) {
		sortedSidecar[key] = sidecar[key];
	}
	await writeSpriteSidecar(sortedSidecar);

	await writeFile(
		resolve(SPRITES_OUT, ".bake-info.json"),
		JSON.stringify({ pinacothecaVersion, bakedAt, counts }, null, 2) + "\n",
	);

	const total = Object.values(counts).reduce((a, b) => a + b, 0);
	const summary = Object.entries(counts)
		.map(([k, v]) => `${k}=${v}`)
		.join(" ");
	console.log(`[sprites] wrote ${total} files (${summary})`);
}

await main();
