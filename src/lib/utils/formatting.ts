import { CITY_NAMES } from "../generated/city-names";
import { COGNOMENS } from "../generated/cognomens";
import { NAME_TEXT } from "../generated/name-text";
import { NATION_NAMES } from "../generated/nation-names";
import { RELIGION_NAMES } from "../generated/religion-names";
import { TRAIT_NAMES } from "../generated/trait-names";
import { UNIT_STATS } from "../generated/unit-stats";

/**
 * Formats enum-style values from the backend by removing prefixes and applying title casing.
 *
 * @param value - The enum value to format (e.g., "NATION_ASSYRIA", "RELIGION_CHRISTIANITY")
 * @param prefix - The prefix to remove (e.g., "NATION_", "RELIGION_")
 * @returns Formatted string with title casing (e.g., "Assyria", "Christianity")
 *
 * @example
 * formatEnum("NATION_ASSYRIA", "NATION_") // returns "Assyria"
 * formatEnum("NATION_OLD_WORLD", "NATION_") // returns "Old World"
 * formatEnum("IMPROVEMENT_GARRISON_1", "IMPROVEMENT_") // returns "Garrison"
 * formatEnum(null, "NATION_") // returns "Unknown"
 */
export function formatEnum(
	value: string | null | undefined,
	prefix: string,
): string {
	if (!value) return "Unknown";

	// Remove the prefix
	const withoutPrefix = value.replace(prefix, "");

	// Convert to lowercase, replace underscores with spaces, and title-case each word
	const formatted = withoutPrefix
		.toLowerCase()
		.split("_")
		.map((word) => word.charAt(0).toUpperCase() + word.slice(1))
		.join(" ");

	// Remove trailing numbers (e.g., "Garrison 1" -> "Garrison", "Poet 2" -> "Poet")
	return formatted.replace(/\s+\d+$/, "");
}

/**
 * The name Old World gives a nation, from its `NATION_*` token — the label to
 * use everywhere a nation is shown.
 *
 * The token is an internal id, not the display name: `NATION_HITTITE` is
 * **Hatti** in game ("Hittite" is the adjective) and `NATION_TAMIL` is
 * **Tamilakam**. The other eleven nations title-case correctly, so the baked
 * table carries only the two and `formatEnum` covers the rest — including any
 * nation from game content newer than the baked reference snapshot. Nullish
 * input still yields `formatEnum`'s "Unknown".
 */
export function nationName(nation: string | null | undefined): string {
	return (
		(nation ? NATION_NAMES[nation] : undefined) ?? formatEnum(nation, "NATION_")
	);
}

/**
 * The name Old World gives a nation **or a tribe** — the label for a value
 * that can be either, which is the union the repo calls a civilization
 * (`getCivilizationColor` takes the same one). A city's holder is that union:
 * the game writes `<Tribe>` only under `City.isTribe()` (City.cs:1263), and
 * then the city has no player at all.
 *
 * The nation arm is `nationName`, baked table and all. The tribe arm is
 * `formatEnum`, which matches what `text-tribe.xml` names 22 of the 23 tribes
 * the crest and colour bakes cover; `TRIBE_CASSANDER` is the one that
 * differs — the game calls it "Cassander's Forces". There is no baked
 * tribe-name table to reach for, so a one-entry `TRIBE_NAMES` bake is what
 * would fix it, here and for every caller at once.
 *
 * `cityOwner` and `unitOwner` (`$lib/game-detail/helpers`) wrap this with the
 * holder's crest key and colour; reach for one of those where a surface needs
 * more than the name.
 */
export function civilizationName(
	civilization: string | null | undefined,
): string {
	if (civilization?.startsWith("TRIBE_")) {
		return formatEnum(civilization, "TRIBE_");
	}
	return nationName(civilization);
}

/**
 * How a human seat is labelled in a player picker: the in-game leader name,
 * falling back to the nation for a save that recorded none.
 *
 * Shared by every surface that labels a seat, such as the upload picker
 * (BulkUploadModal), since they label the same seats of the same save and
 * must not drift. AI seats land on the nation branch by the same rule rather
 * than a separate one: 121 of the 122 AI seats across the 116 saves in
 * test-data/saves/ carry no name, and all 122 carry a nation. Takes the roster
 * shape structurally, such as `PlayerRosterEntry`, rather than importing it,
 * since this module is the display layer.
 *
 * No further fallback: `nationName` already resolves a null nation to
 * "Unknown", so a seat with neither name nor nation gets that rather than a
 * placeholder.
 */
export function seatLabel(seat: {
	player_name: string;
	nation: string | null;
}): string {
	return seat.player_name || nationName(seat.nation);
}

/**
 * Each player's label where the players of one game must be told apart: the
 * nation's name, with the player's name appended when another player of the
 * same game plays that nation (a player with no name gets `#` and the id).
 * Takes every player of the game, AI included, because the AI seats are what
 * the nation can collide with.
 *
 * The game-detail tabs label every player with it (`resolvePlayers`,
 * `$lib/game-detail/helpers`), and the Worker names each side of the
 * momentum summary with it (`cloud/src/momentum-summary/summary.ts`), so a
 * sentence and the panel beside it name a side the same way.
 */
export function playerLabels(
	players: readonly { id: number; playerName: string; nation: string | null }[],
): string[] {
	const nationCounts = new Map<string, number>();
	for (const p of players) {
		const key = p.nation ?? "";
		nationCounts.set(key, (nationCounts.get(key) ?? 0) + 1);
	}
	return players.map((p) => {
		const base = nationName(p.nation);
		if ((nationCounts.get(p.nation ?? "") ?? 0) <= 1) return base;
		return `${base} (${p.playerName.length > 0 ? p.playerName : `#${p.id}`})`;
	});
}

/**
 * The cognomen Old World gives a ruler, from its `COGNOMEN_*` token — with the
 * article, as the game writes it ("the Wise", "alcaras the Wise").
 *
 * The token is an internal id, not the label: `COGNOMEN_BRAVE` displays as
 * **the Drillmaster**. The English string was rewritten and the id kept its
 * original word — the same split the difficulty levels show, where
 * `DIFFICULTY_GREAT` is "Fragile". It is the only one of the 63 where the two
 * disagree, so the baked table settles it and `formatEnum` covers a cognomen
 * from game content newer than the baked reference snapshot, as `nationName`
 * does for a nation.
 */
export function cognomenName(cognomen: string): string {
	return (
		COGNOMENS[cognomen]?.name ?? `the ${formatEnum(cognomen, "COGNOMEN_")}`
	);
}

/**
 * The name Old World gives a character, from the save's `NAME_*` token.
 *
 * The token is an internal id, not a name: it only title-cases into the right
 * name by coincidence, which it does for most of the base game and for none of
 * Hatti (whose pool is `NAME_HITTITE_MALE03`-style indices). The baked table
 * carries every name that resolves to something else — the Hatti pool, prefixed
 * tokens (`NAME_TUTOR_ARISTOTLE` → Aristotle), hyphenated names
 * (`NAME_SAMMU_RAMAT` → Sammu-ramat) — and `formatEnum` still covers the rest,
 * including tokens from game content newer than the baked reference snapshot.
 */
export function characterName(token: string | null | undefined): string {
	return (token ? NAME_TEXT[token] : undefined) ?? formatEnum(token, "NAME_");
}

/**
 * The name Old World gives a trait, from its `TRAIT_*` token — the label to use
 * everywhere a trait is named.
 *
 * `formatEnum` title-cases the id, which misses 105 of trait.xml's 306: it
 * capitalizes particles and cannot recover an apostrophe ("Sword Of The Gods"
 * for "Sword of the Gods", "Fools Ring" for "Fool's Ring"), it drops an
 * article ("Rising Star" for "A Rising Star"), and for the dynasty traits the
 * id is a developer filing name rather than a name at all —
 * `TRAIT_HANNIBAL_LEADER` is "Grace of Ba'al" and `TRAIT_CLERGY_JEWISH` is
 * "Kohen". The baked table carries those and `formatEnum` covers the rest,
 * including a trait from game content newer than the baked reference snapshot.
 *
 * The archetypes are in the table too ("Hero", not "Hero Archetype"), and
 * `formatArchetype` reads the same table, so the two cannot disagree — reach
 * for that one where a character's `archetype` field is the input, since its
 * fallback also covers an archetype newer than the baked snapshot.
 */
export function traitName(trait: string | null | undefined): string {
	return (
		(trait ? TRAIT_NAMES[trait] : undefined) ?? formatEnum(trait, "TRAIT_")
	);
}

/**
 * The name Old World gives a religion, from its `RELIGION_*` token — the label
 * to use everywhere a religion is named.
 *
 * `formatEnum` title-cases the id, which is wrong for the ten
 * `RELIGION_PAGAN_*` religions: `RELIGION_PAGAN_GREECE` is "Greek Paganism" in
 * game, not "Pagan Greece". The baked table carries those and `formatEnum`
 * covers the rest, including a religion from game content newer than the
 * baked reference snapshot.
 */
export function religionName(religion: string | null | undefined): string {
	return (
		(religion ? RELIGION_NAMES[religion] : undefined) ??
		formatEnum(religion, "RELIGION_")
	);
}

/**
 * The name Old World gives a city, as `City.getName` (`City.cs:4304`) does:
 * the text of its `CITYNAME_*` token, or else the custom name the save writes
 * in its place.
 *
 * The token's text is not its title-cased id for 61 of the 611: `CITYNAME_ATHENS`
 * is "Athenai" and `CITYNAME_PER_AMUN` is "Per-Amun". The baked table carries
 * those, and `formatEnum` covers the rest. A custom name is no token, and is
 * shown as written: 220 of the 2,531 cities in test-data/saves/ carry one
 * ("Hippo Regius").
 */
export function cityName(city: string): string {
	return city.startsWith("CITYNAME_")
		? (CITY_NAMES[city] ?? formatEnum(city, "CITYNAME_"))
		: city;
}

/**
 * The name Old World gives a unit, from its `UNIT_*` token.
 *
 * `formatEnum` over the zType disagrees with the game for 13 of `unit.xml`'s
 * 91 combat units, and not only on the tribal tiers: it title-cases the id, so
 * it keeps the British spelling the game localizes ("Armoured Elephant" for
 * "Armored Elephant"), cannot recover an apostrophe ("Dmt Warrior" for "D'mt
 * Warrior"), reverses a compound ("Archer Elephant" for "Elephant Archer"),
 * and for a handful the id is a filing name rather than a name at all —
 * `UNIT_SCOUT_HANNO_NAVIGATOR` is "Explorer" and `UNIT_HITTITE_CHARIOT_2` is
 * "Three Man Chariot", not "Elite Hittite Chariot". The six religion disciples
 * substitute their religion ("Hindu Brahmin", not "Hinduism Disciple"). The
 * baked `name` on `UNIT_STATS` carries all of it, resolved the way
 * `HelpText.buildUnitNameVariable` (`HelpText.Game.cs:2704`) resolves it.
 *
 * The `formatEnum` fallback is only reached by a unit type newer than the
 * baked reference snapshot, where it drops the Elite tier the way
 * `specialistName`'s fallback drops a specialist's.
 *
 * Here rather than beside its callers because they are spread across the
 * app, such as the game-detail cards and the challenge rules editor.
 */
export function unitName(unit: string): string {
	return UNIT_STATS[unit]?.name ?? formatEnum(unit, "UNIT_");
}

/**
 * Escapes the five HTML metacharacters so a string can be interpolated into
 * HTML that renders as markup: an ECharts tooltip `formatter` return value,
 * which ECharts injects via `innerHTML` (the default `renderMode`), or an
 * EventRail marker's `tooltipHtml`. Needed for text from a user or a save:
 * Discord display names, free-text caster names, player names, and labels
 * built from save values. That includes an enum value passed through
 * `formatEnum`, which keeps `<`, `>` and `=`. The Worker's blob schema checks
 * at most that an enum field is a string. A crafted upload can put markup in
 * one. Baked text and constants need no escaping. `&` is replaced first so
 * the entities the later rules introduce aren't double-escaped.
 *
 * @example
 * escapeHtml('<img src=x onerror=alert(1)>') // "&lt;img src=x onerror=alert(1)&gt;"
 */
export function escapeHtml(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

// Roman-numeral place-value tables (thousands handled separately as repeated "M").
// Ported from Old World's RomanNumerals.ToRomanNumeral (Reference NumeralSystems.cs).
const ROMAN_HUNDREDS = [
	"",
	"C",
	"CC",
	"CCC",
	"CD",
	"D",
	"DC",
	"DCC",
	"DCCC",
	"CM",
];
const ROMAN_TENS = ["", "X", "XX", "XXX", "XL", "L", "LX", "LXX", "LXXX", "XC"];
const ROMAN_ONES = ["", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX"];

/**
 * Converts a positive integer to a Roman numeral, matching Old World's leader
 * regnal-suffix rendering (e.g. the "II" in "Meera II"). Returns "" for values
 * below 1, since suffix 1 (first of the name) is shown without a numeral.
 *
 * @example
 * toRomanNumeral(2) // "II"
 * toRomanNumeral(14) // "XIV"
 */
export function toRomanNumeral(value: number): string {
	if (value < 1) return "";
	const thousands = "M".repeat(Math.floor(value / 1000));
	return (
		thousands +
		ROMAN_HUNDREDS[Math.floor((value % 1000) / 100)] +
		ROMAN_TENS[Math.floor((value % 100) / 10)] +
		ROMAN_ONES[value % 10]
	);
}

/**
 * A count with its noun, singular for exactly 1. The plural defaults to the
 * noun plus "s"; pass it when the word doesn't take one ("city", "cities").
 *
 * @example
 * plural(1, "unit") // "1 unit"
 * plural(3, "city", "cities") // "3 cities"
 */
export function plural(
	n: number,
	noun: string,
	pluralNoun = `${noun}s`,
): string {
	return `${n} ${n === 1 ? noun : pluralNoun}`;
}

/**
 * A number of turns with its noun, so a one-turn span doesn't read "1 turns".
 * The game has no plural-aware string of its own — its own turn counts carry a
 * label instead ("Turns: {0}", TEXT_HOF_TOOLTIP_TURNS) — so the plural is ours.
 *
 * @example
 * turnCount(1) // "1 turn"
 * turnCount(4) // "4 turns"
 */
export function turnCount(turns: number): string {
	return plural(turns, "turn");
}

/**
 * A turn as a label, the form every chart tooltip heads its turn with.
 *
 * @example
 * turnLabel(45) // "Turn 45"
 */
export function turnLabel(turn: number): string {
	return `Turn ${turn}`;
}

/**
 * A number rounded to a whole one, with thousands separators — the form chart
 * tooltips print a value in. `—` stands in for a missing value, and for NaN or
 * Infinity, which ECharts' own rows print as `-`.
 *
 * @example
 * formatInteger(12345.6) // "12,346"
 * formatInteger(-0.4) // "0"
 * formatInteger(null) // "—"
 */
export function formatInteger(value: number | null | undefined): string {
	if (value == null || !Number.isFinite(value)) return "—";
	// Adding 0 turns the -0 that Math.round(-0.4) returns into 0, which
	// toLocaleString would otherwise print as "-0".
	return (Math.round(value) + 0).toLocaleString("en-US");
}

/**
 * A 0–1 ratio as a whole percentage. A caller holding a 0–100 value divides
 * it by 100 first.
 *
 * @example
 * formatPercent(0.3) // "30%"
 * formatPercent(0.575) // "58%"
 * formatPercent(null) // "—"
 */
export function formatPercent(ratio: number | null | undefined): string {
	if (ratio == null || !Number.isFinite(ratio)) return "—";
	// ratio * 100 can land just under a half: 23 / 40 is 0.575, and 0.575 * 100
	// is 57.49999999999999, which rounds to 57. Cutting the product to 15
	// significant digits drops that float error, so it rounds to 58 the way
	// the 0–100 value 57.5 does.
	return `${formatInteger(Number((ratio * 100).toPrecision(15)))}%`;
}

/**
 * A count out of a total, with its rate. The rate is the caller's rather than
 * `part / whole`, so a chart can show a rate the server computed and guarded
 * against a zero denominator (see `WinLossRow` in `$lib/stats/charts/helpers`).
 * `unit` names what the total counts, when the label beside it doesn't.
 *
 * @example
 * formatFraction(3, 10, 0.3) // "3 / 10 (30%)"
 * formatFraction(3, 10, 0.3, "games") // "3 / 10 games (30%)"
 * formatFraction(0, 0, null) // "0 / 0 (—)"
 */
export function formatFraction(
	part: number,
	whole: number,
	rate: number | null,
	unit?: string,
): string {
	const total = unit ? `${formatInteger(whole)} ${unit}` : formatInteger(whole);
	return `${formatInteger(part)} / ${total} (${formatPercent(rate)})`;
}

/**
 * A win/loss record, the form the Swiss standings table shows it in.
 *
 * @example
 * formatRecord(3, 2) // "3-2"
 */
export function formatRecord(wins: number, losses: number): string {
	return `${wins}-${losses}`;
}

/**
 * Formats map class values by removing the MAPCLASS prefix and splitting PascalCase.
 *
 * @param value - The map class value (e.g., "MAPCLASS_MapScriptContinent", "MAPCLASS_AridPlateau")
 * @returns Formatted string (e.g., "Continent", "Arid Plateau")
 *
 * @example
 * formatMapClass("MAPCLASS_MapScriptContinent") // returns "Continent"
 * formatMapClass("MAPCLASS_MapScriptHardwoodForest") // returns "Hardwood Forest"
 * formatMapClass("MAPCLASS_AridPlateau") // returns "Arid Plateau"
 * formatMapClass(null) // returns "Unknown"
 */
export function formatMapClass(value: string | null | undefined): string {
	if (!value) return "Unknown";

	// Remove the MAPCLASS_MapScript prefix (if present), or just MAPCLASS_ prefix.
	// Case-insensitive: the Empires of the Indus DLC ships scripts spelled with a
	// lowercase 's' (MAPCLASS_Mapscript…), which a case-sensitive match would miss,
	// leaving a stray "Mapscript" word in the output.
	let withoutPrefix = value.replace(/^MAPCLASS_MapScript/i, "");
	if (withoutPrefix === value) {
		// MapScript wasn't present, try removing just MAPCLASS_
		withoutPrefix = value.replace(/^MAPCLASS_/, "");
	}

	// Split PascalCase by inserting space before capital letters
	// Then trim and clean up any extra spaces
	return withoutPrefix
		.replace(/([A-Z])/g, " $1")
		.trim()
		.replace(/\s+/g, " ");
}

/**
 * Formats a date string to YYYY-MM-DD format for consistent display across the app.
 *
 * @param dateStr - The date string to format (ISO 8601 format from backend)
 * @returns Formatted date string in YYYY-MM-DD format
 *
 * @example
 * formatDate("2025-01-15T12:00:00Z") // returns "2025-01-15"
 * formatDate(null) // returns "Unknown"
 */
export function formatDate(dateStr: string | null | undefined): string {
	if (!dateStr) return "Unknown";
	const date = new Date(dateStr);
	return date.toISOString().split("T")[0];
}

// Human label for a video/stream platform id (see cloud/src/video/). Known
// platforms get a proper cased name; anything else is capitalized so a new
// provider renders sensibly before this map is updated.
const VIDEO_PLATFORM_LABELS: Record<string, string> = { youtube: "YouTube" };
export function platformLabel(platform: string): string {
	return (
		VIDEO_PLATFORM_LABELS[platform] ??
		platform.charAt(0).toUpperCase() + platform.slice(1)
	);
}

// Display locale for every scheduled-time surface. Pinned rather than following
// the viewer: the app is English throughout, so the viewer's own locale would
// translate month names ("30. Mai") in the middle of an otherwise English page.
// en-US also renders the meridiem as "PM" — en-CA, which these helpers used to
// pass, writes "7:30 p.m.". Only the LANGUAGE is fixed here; a LOCAL time's
// clock face still follows the viewer (see viewerClockOptions).
export const TIME_LOCALE = "en-US";

// The face for the CANONICAL UTC clock: the UTC position of a zone toggle, and
// the UTC half of a dual render. "14:30 UTC" is how a match is agreed,
// announced, and cast, so that half reads 24-hour whatever face the viewer's
// locale prefers — otherwise the one value everybody quotes acquires a second
// spelling. The viewer's own face belongs to the LOCAL half, where it answers
// "when is that for me".
//
// Scoped to the canonical clock, NOT to the string "UTC": a viewer whose own
// zone is UTC and whose locale is 12-hour gets "2:30 PM UTC" from the LOCAL
// half, and that is correct. They asked for their clock, and UTC is its honest
// label — sitting where "PDT" or "GMT+9" would for anyone else. Deciding it by
// the label instead would mean guessing: London reads "GMT" half the year,
// Reykjavik and Accra read "GMT" always, Lisbon reads "GMT+0", all at offset
// zero, so any test that catches those overreaches and any test that spares
// them catches only machines literally set to UTC.
const UTC_CLOCK_OPTIONS: Intl.DateTimeFormatOptions = {
	hour: "2-digit",
	minute: "2-digit",
	hour12: false,
};

// Resolved once per session. What's cached is the BROWSER's answer, which a
// page can't change — not the face on screen, which the header toggle now flips
// at will (clock-face.svelte.ts layers the explicit choice over this). Probing
// Intl builds a throwaway DateTimeFormat, and this is the default every viewer
// who has never touched the toggle falls back to on every render.
let cached12Hour: boolean | undefined;

/**
 * Whether the viewer's locale writes clock times on a 12-hour face ("7:30 PM")
 * rather than a 24-hour one ("19:30"). Asking Intl for the viewer's own hour
 * cycle gets the split right where a hardcoded 24-hour face left 12-hour
 * readers misreading every tournament time. The split is regional, not
 * English-vs-not: en-US/AU/NZ/IN/PH read 12-hour and so do es-MX, ko-KR, ar-EG
 * and hi-IN, while en-GB/IE/ZA sit with ja-JP, de-DE and fr-FR on 24-hour.
 * Governs LOCAL times only; UTC keeps its own 24-hour face (see
 * UTC_CLOCK_OPTIONS).
 *
 * This is the BROWSER's answer, and only a default: a viewer who has picked a
 * face in the header toggle overrides it. Call clockFaceIs12Hour() from
 * $lib/stores/clock-face instead — it layers the saved choice over this — unless
 * you specifically want what the browser reports.
 */
export function viewerUses12Hour(): boolean {
	// There is no viewer to ask during SSR, and the Worker resolves en-US/UTC —
	// so probing there would render every local time on a 12-hour face for
	// everyone, including the "2:30 PM UTC" that UTC_CLOCK_OPTIONS exists to
	// prevent, and including readers whose own clock is 24-hour. The canonical
	// face is the honest first paint; hydration upgrades the viewers who do read
	// 12-hour. Same `document` probe readPrefCookie uses (pref-cookie.svelte.ts),
	// spelled through `globalThis` rather than as a bare `typeof document`:
	// this module is imported by cloud/src/og-card/, and the Worker tsconfig
	// ships no DOM lib, so the bare form is an error there rather than a
	// guard. Identical at runtime — `document` is a real object wherever it is
	// declared at all.
	if (!("document" in globalThis)) return false;
	return (cached12Hour ??=
		new Intl.DateTimeFormat(undefined, { hour: "numeric" }).resolvedOptions()
			.hour12 === true);
}

// The hour/minute half of a LOCAL scheduled time, on the viewer's own clock
// face. hour12 is passed explicitly because TIME_LOCALE is pinned — en-US would
// otherwise force a 12-hour face on everyone. The 12-hour face uses "numeric"
// so it reads "7:30 PM" rather than a zero-padded "07:30 PM"; the 24-hour face
// keeps the padding that lines a column of times up.
//
// The face arrives as an argument rather than being looked up here: it is a
// reactive preference (clock-face.svelte.ts), and reading a rune from this
// module would pull $state into the ten bake scripts that import it under tsx,
// where it doesn't exist. Callers read it in their own reactive context, which
// is also what makes a flip re-render them.
function viewerClockOptions(use12Hour: boolean): Intl.DateTimeFormatOptions {
	return {
		hour: use12Hour ? "numeric" : "2-digit",
		minute: "2-digit",
		hour12: use12Hour,
	};
}

/**
 * Whether an instant's year, read in the given timezone, differs from the
 * current year in that same zone. Schedule displays normally omit the year (it's
 * almost always "this year" and clutters the line), but that hides an off-by-a-
 * year date — a match mistakenly set to 2025 instead of 2026 renders as a bare
 * "Jul 2" and masquerades as a same-year date. Callers add the year only when
 * this returns true, so a wrong year is immediately visible.
 *
 * @param d - the instant
 * @param timeZone - IANA zone name, or undefined for the viewer's local zone
 */
function isDifferentYear(d: Date, timeZone: string | undefined): boolean {
	const yearOf = (x: Date) =>
		x.toLocaleDateString(TIME_LOCALE, { timeZone, year: "numeric" });
	return yearOf(d) !== yearOf(new Date());
}

/**
 * The calendar day an instant falls on in the chosen zone, as its numeric
 * year/month/day. Out of formatToParts rather than off the Date, for
 * formatLongDate's reason: `getDate()` answers in the viewer's zone whatever
 * `timeZone` asked for, so a number read anywhere but the parts belongs to a
 * different calendar than the one that was asked for.
 *
 * Numbers rather than a formatted day, because callers want numbers: the key
 * below, for example, assembles its own "YYYY-MM-DD" instead of trusting a
 * locale to emit ISO order.
 */
function zonedDayParts(
	d: Date,
	zone: "utc" | "local",
): { year: number; month: number; day: number } {
	const parts = new Intl.DateTimeFormat(TIME_LOCALE, {
		timeZone: zone === "utc" ? "UTC" : undefined,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).formatToParts(d);
	const value = (type: Intl.DateTimeFormatPartTypes): string =>
		parts.find((part) => part.type === type)?.value ?? "";
	return {
		year: Number(value("year")),
		month: Number(value("month")),
		day: Number(value("day")),
	};
}

/**
 * The calendar day an instant falls on in the chosen zone, as "YYYY-MM-DD".
 * The zone is the whole point: a 23:00 UTC instant is already tomorrow for a
 * viewer east of it, so anything that buckets or counts days has to be told
 * which calendar it is counting on.
 *
 * @param d - the instant
 * @param zone - "utc" for the canonical UTC calendar, "local" for the viewer's
 */
export function zonedDayKey(d: Date, zone: "utc" | "local"): string {
	const pad = (n: number): string => String(n).padStart(2, "0");
	const { year, month, day } = zonedDayParts(d, zone);
	return `${year}-${pad(month)}-${pad(day)}`;
}

// Whole calendar days from `from` to `to` on `zone`'s calendar — what a person
// means by "tomorrow" or "in 2 days". Counting day boundaries crossed rather
// than elapsed 24-hour blocks is the distinction that matters: 23:00 tonight →
// 22:00 tomorrow is 23 hours but one sleep, while 23:00 tonight → 01:00 the day
// after is 26 hours and two.
//
// Date.UTC turns each day into a whole-day index so the two can be subtracted.
// The zone's offsets and DST shifts were already spent reading the parts, so
// the arithmetic itself stays clear of them.
function calendarDayDiff(from: Date, to: Date, zone: "utc" | "local"): number {
	const dayIndex = (d: Date): number => {
		const { year, month, day } = zonedDayParts(d, zone);
		return Date.UTC(year, month - 1, day) / 86_400_000;
	};
	return dayIndex(to) - dayIndex(from);
}

/**
 * The short name of a timezone for a given instant, e.g. "PDT" / "EST" — the
 * same abbreviation the scheduled-time helpers append to a local clock. It is
 * DST-dependent, so it resolves for a specific instant (defaulting to now).
 * Returns "" when the environment can't produce one (and on the UTC worker
 * during SSR, where the viewer's own zone resolves to "UTC"/"GMT").
 *
 * @param date - the instant to read the zone name for (defaults to now)
 * @param timeZone - IANA zone id, or undefined for the viewer's local zone
 */
export function shortTimeZoneName(
	date: Date = new Date(),
	timeZone?: string,
): string {
	return (
		new Intl.DateTimeFormat(TIME_LOCALE, { timeZone, timeZoneName: "short" })
			.formatToParts(date)
			.find((p) => p.type === "timeZoneName")?.value ?? ""
	);
}

/**
 * Writes an IANA zone id for a human, e.g. "America/New_York (EDT, GMT-4)" —
 * the id, its abbreviation for the instant, and its offset. Used verbatim by
 * every surface that shows a zone. In the timezone dropdowns, for example, the
 * offset is what tells two same-city entries apart.
 *
 * The abbreviation is dropped when the runtime has none to give and answers
 * with the offset instead ("Asia/Kolkata (GMT+5:30, GMT+5:30)" reads as a bug),
 * which is what happens for most zones outside the Americas — and when it is
 * only the offset's own prefix ("Europe/London (GMT, GMT+0)"). Returns the id
 * unchanged if the runtime can't resolve it at all, so a stored zone that a
 * later tzdata dropped still renders as itself rather than vanishing.
 *
 * @param zone - IANA zone id
 * @param date - the instant to resolve the abbreviation and offset at
 */
export function formatTimeZone(zone: string, date: Date = new Date()): string {
	const offset = timeZoneOffsetName(date, zone);
	if (!offset) return zone;
	const short = shortTimeZoneName(date, zone);
	return short && !offset.startsWith(short)
		? `${zone} (${short}, ${offset})`
		: `${zone} (${offset})`;
}

/**
 * A zone's UTC offset for an instant, as the runtime spells it ("GMT-4",
 * "GMT+5:30"). "" when the zone isn't one the runtime knows — the signal
 * {@link formatTimeZone} reads to mean "don't decorate this id".
 *
 * @param date - the instant to read the offset at
 * @param timeZone - IANA zone id, or undefined for the viewer's local zone
 */
function timeZoneOffsetName(date: Date, timeZone?: string): string {
	try {
		return (
			new Intl.DateTimeFormat(TIME_LOCALE, {
				timeZone,
				timeZoneName: "shortOffset",
			})
				.formatToParts(date)
				.find((p) => p.type === "timeZoneName")?.value ?? ""
		);
	} catch {
		return "";
	}
}

/**
 * Formats an ISO instant as a UTC date + 24-hour time for display, e.g.
 * "May 30, 14:30" — the canonical face for every viewer, 12-hour locales
 * included (see {@link UTC_CLOCK_OPTIONS}). Callers append a " UTC" label. The
 * year is shown only when it isn't the current year (see
 * {@link isDifferentYear}).
 *
 * @param iso - ISO-8601 instant string, or null/undefined
 * @returns "MMM D, HH:MM" (or "MMM D, YYYY, HH:MM" off-year) in UTC, or "" when
 *   the input is empty/invalid
 */
export function formatScheduledUtc(iso: string | null | undefined): string {
	if (!iso) return "";
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return "";
	return d.toLocaleString(TIME_LOCALE, {
		timeZone: "UTC",
		month: "short",
		day: "numeric",
		...(isDifferentYear(d, "UTC") ? { year: "numeric" as const } : {}),
		...UTC_CLOCK_OPTIONS,
	});
}

/**
 * Formats an ISO instant as the UTC display (see {@link formatScheduledUtc})
 * followed by the same instant in the viewer's local timezone, e.g.
 * "May 30, 14:30 UTC (07:30 PDT)". The local part is appended inline so a
 * viewer never has to do the timezone math themselves.
 *
 * Two refinements keep the parenthetical honest and uncluttered:
 * - It is omitted entirely when the viewer is effectively on UTC (zero offset,
 *   e.g. GMT/Iceland), since "(14:30 UTC)" would just echo the primary value.
 * - The local date is included only when it differs from the UTC date — far
 *   eastern/western zones can roll the instant onto a neighbouring day, and a
 *   bare "(00:30 JST)" next to "May 30" would be misleading.
 *
 * The two halves are deliberately allowed to differ in face: the UTC primary
 * is always 24-hour, while the parenthetical is the viewer's own clock, so a
 * 12-hour reader gets "May 30, 14:30 UTC (7:30 AM PDT)" — the canonical value
 * plus its translation, which is the whole point of the line.
 *
 * @param iso - ISO-8601 instant string, or null/undefined
 * @param use12Hour - the viewer's clock face, from clockFaceIs12Hour(). Governs
 *   the parenthetical local half only; the UTC primary is always 24-hour.
 * @returns "MMM D, HH:MM UTC (<time> TZ)" (date in the local part only when it
 *   differs), or "" when the input is empty/invalid
 */
export function formatScheduledWithLocal(
	iso: string | null | undefined,
	use12Hour: boolean,
): string {
	const utc = formatScheduledUtc(iso);
	if (!utc) return "";
	const d = new Date(iso as string);

	const dateOpts: Intl.DateTimeFormatOptions = {
		month: "short",
		day: "numeric",
	};
	const utcDate = d.toLocaleDateString(TIME_LOCALE, {
		...dateOpts,
		timeZone: "UTC",
	});
	const localDate = d.toLocaleDateString(TIME_LOCALE, dateOpts);

	// Whether the viewer sits on UTC is a fact about the instant, not about how
	// it's written, so the test renders BOTH sides on the canonical face. Testing
	// the display strings instead would misfire now that the halves can differ in
	// face: a 12-hour viewer on UTC would fail the equality and be handed the
	// useless "May 30, 14:30 UTC (2:30 PM GMT)".
	const utcTime = d.toLocaleTimeString(TIME_LOCALE, {
		...UTC_CLOCK_OPTIONS,
		timeZone: "UTC",
	});
	const localTimeUtcFace = d.toLocaleTimeString(TIME_LOCALE, UTC_CLOCK_OPTIONS);

	// Viewer is effectively on UTC — the local part would just echo the primary.
	if (localDate === utcDate && localTimeUtcFace === utcTime)
		return `${utc} UTC`;

	const localTime = d.toLocaleTimeString(
		TIME_LOCALE,
		viewerClockOptions(use12Hour),
	);
	const tzName = shortTimeZoneName(d);

	// The local date is shown only on a day rollover; include its year when it
	// isn't the current year, mirroring the UTC primary (formatScheduledUtc).
	// The rollover check itself stays year-agnostic — a same-instant UTC/local
	// year gap only happens across the New Year boundary, which already differs
	// by day, so the day comparison catches it.
	const localDateDisplay = isDifferentYear(d, undefined)
		? d.toLocaleDateString(TIME_LOCALE, { ...dateOpts, year: "numeric" })
		: localDate;

	const local =
		localDate === utcDate
			? `${localTime} ${tzName}`
			: `${localDateDisplay}, ${localTime} ${tzName}`;

	return `${utc} UTC (${local.trim()})`;
}

/**
 * Formats an ISO instant in a single chosen timezone, e.g. "May 30, 14:30 UTC"
 * (zone="utc") or "May 30, 07:30 PDT" (zone="local"). Unlike
 * {@link formatScheduledWithLocal}, which always shows both, this renders one
 * zone — for surfaces with an explicit UTC/Local toggle where the viewer has
 * already chosen which clock to read.
 *
 * @param iso - ISO-8601 instant string, or null/undefined
 * @param zone - "utc" for the canonical UTC clock, "local" for the viewer's
 * @param use12Hour - the viewer's clock face, from clockFaceIs12Hour(). Applies
 *   to the local clock only; the UTC one is always 24-hour.
 * @returns "MMM D, <time> <TZ>" — 24-hour on the UTC clock, the viewer's own
 *   face on the local one — or "" when the input is empty/invalid
 */
export function formatScheduledInZone(
	iso: string | null | undefined,
	zone: "utc" | "local",
	use12Hour: boolean,
): string {
	if (!iso) return "";
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return "";

	if (zone === "utc") {
		const utc = formatScheduledUtc(iso);
		return utc ? `${utc} UTC` : "";
	}

	const dateTime = d.toLocaleString(TIME_LOCALE, {
		month: "short",
		day: "numeric",
		...(isDifferentYear(d, undefined) ? { year: "numeric" as const } : {}),
		...viewerClockOptions(use12Hour),
	});
	const tzName = shortTimeZoneName(d);
	return tzName ? `${dateTime} ${tzName}` : dateTime;
}

/**
 * The time half alone of {@link formatScheduledInZone} — no date, no zone
 * label, e.g. "14:30" (or "2:30 PM"). For surfaces whose own chrome already
 * carries the date and zone, like the matches calendar, where the day cell
 * names the day and the toggle names the zone.
 *
 * @param iso - ISO-8601 instant string, or null/undefined
 * @param zone - "utc" for the canonical UTC clock, "local" for the viewer's
 * @param use12Hour - the viewer's clock face, from clockFaceIs12Hour(). Applies
 *   to the local clock only; the UTC one is always 24-hour.
 * @returns the clock time in that zone, or "" when the input is empty/invalid
 */
export function formatScheduledTimeInZone(
	iso: string | null | undefined,
	zone: "utc" | "local",
	use12Hour: boolean,
): string {
	if (!iso) return "";
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return "";
	return zone === "utc"
		? d.toLocaleTimeString(TIME_LOCALE, {
				...UTC_CLOCK_OPTIONS,
				timeZone: "UTC",
			})
		: d.toLocaleTimeString(TIME_LOCALE, viewerClockOptions(use12Hour));
}

/**
 * Formats a game title for display, using intelligent fallbacks.
 *
 * Rules (first match wins):
 * 1. Owner-set display_name (always wins — the user explicitly chose this).
 * 2. game_name from the save, if it's a real name (not the "GameN" pattern
 *    Old World writes when the player never customized the name).
 * 3. "{Nation} - {Turns} turns"
 * 4. Just nation, just turns, or "Game {ID}".
 *
 * @param game - Game data containing optional display_name, save name, nation, turns, and ID
 * @returns Formatted game title string
 *
 * @example
 * formatGameTitle({ display_name: "MP vs Joe", ... }) // returns "MP vs Joe"
 * formatGameTitle({ game_name: "My Epic Campaign", ... }) // returns "My Epic Campaign"
 * formatGameTitle({ game_name: "Game 5", save_owner_nation: "NATION_ROME", total_turns: 100, ... }) // returns "Rome - 100 turns"
 * formatGameTitle({ game_name: null, save_owner_nation: "NATION_EGYPT", total_turns: null, match_id: 3 }) // returns "Egypt"
 */
/**
 * Strips Unity TextMeshPro rich text markup from a string.
 * Removes tags like <color=#e3c08c>, <link="...">, <sprite="..." name="..." tint>, etc.
 * Also handles Old World specific patterns like icon(YIELD_SOMETHING) and link(CONCEPT_SOMETHING).
 *
 * @param text - The text containing markup to strip
 * @returns Plain text with all markup tags removed
 *
 * @example
 * stripMarkup("Discovered <color=#e3c08c><link=\"HELP\">Tech</link></color>") // returns "Discovered Tech"
 * stripMarkup("link(CONCEPT_AMBITION): icon(YIELD_LEGITIMACY) Send") // returns "Ambition: Send"
 * stripMarkup(null) // returns ""
 */
export function stripMarkup(text: string | null | undefined): string {
	if (!text) return "";

	return (
		text
			// Remove all angle-bracket tags (Unity TextMeshPro rich text)
			.replace(/<[^>]*>/g, "")
			// Remove icon(...) patterns entirely
			.replace(/icon\([^)]*\)\s*/g, "")
			// Replace link(CONCEPT_SOMETHING) with formatted "Something".
			// OW also emits link(...,N) with a count/declension argument
			// (e.g. link(UNIT_AKKADIAN_ARCHER,2)); discard that argument.
			.replace(/link\(CONCEPT_([^),]+)(?:,[^)]*)?\)/g, (_, concept) => {
				// Convert SOMETHING_LIKE_THIS to "Something Like This"
				return concept
					.toLowerCase()
					.split("_")
					.map((word: string) => word.charAt(0).toUpperCase() + word.slice(1))
					.join(" ");
			})
			// Replace any remaining link(...) patterns with their content
			.replace(/link\(([^),]+)(?:,[^)]*)?\)/g, (_, content) => {
				// Extract meaningful part after prefix (e.g., "TECH_IRONWORKING" -> "Ironworking")
				const parts = content.split("_");
				if (parts.length > 1) {
					return parts
						.slice(1)
						.map(
							(word: string) =>
								word.charAt(0).toUpperCase() + word.slice(1).toLowerCase(),
						)
						.join(" ");
				}
				return content;
			})
			.trim()
	);
}

/**
 * The name a save actually carries, or null when it was never named.
 *
 * Two sources, in order: the owner's rename always wins — even when it happens
 * to match the auto-generated "GameN" pattern, because the user chose it — and
 * otherwise the game's own name unless that IS the auto-generated pattern,
 * which names nothing a player would recognize.
 *
 * Split out of formatGameTitle (its first two branches) for the surfaces that
 * want the name only, and nothing derived in its place: the profile Games
 * table shows it as subtext under the matchup, where formatGameTitle's
 * "{Nation} - {N} turns" fallback would restate the row's own nation and turn
 * columns.
 */
export function savedGameName(game: {
	display_name?: string | null;
	game_name: string | null;
}): string | null {
	if (game.display_name != null && game.display_name.trim() !== "") {
		return game.display_name;
	}
	if (
		game.game_name != null &&
		game.game_name !== "" &&
		!game.game_name.match(/^Game\d+$/)
	) {
		return game.game_name;
	}
	return null;
}

export function formatGameTitle(game: {
	display_name?: string | null;
	game_name: string | null;
	save_owner_nation: string | null;
	total_turns: number | null;
	match_id: number;
}): string {
	const named = savedGameName(game);
	if (named !== null) return named;

	// Fall back to the nation's in-game name plus the turn count
	const formattedNation = game.save_owner_nation
		? nationName(game.save_owner_nation)
		: null;

	// Fallback: use nation and turns if available
	if (formattedNation !== null && game.total_turns != null) {
		return `${formattedNation} - ${game.total_turns} turns`;
	}

	if (formattedNation !== null) {
		return formattedNation;
	}

	if (game.total_turns != null) {
		return `Turn ${game.total_turns}`;
	}

	return `Game ${game.match_id}`;
}

/**
 * formatGameTitle for a stored game's D1 fields, which name the owner's nation
 * `user_nation` and carry no match_id. The 0 is reached only when name, nation
 * and turns are all missing.
 */
export function formatStoredGameTitle(game: {
	display_name?: string | null;
	game_name: string | null;
	user_nation: string | null;
	total_turns: number | null;
}): string {
	return formatGameTitle({
		display_name: game.display_name,
		game_name: game.game_name,
		save_owner_nation: game.user_nation,
		total_turns: game.total_turns,
		match_id: 0,
	});
}

/**
 * A day in the short "4 Sep" form, on the pinned locale so the month never
 * arrives translated and server and client agree across hydration.
 *
 * `timeZone` names the clock the day is read on. The tournament header needs
 * UTC for `starts_at` and the viewer's own zone for `completed_at`, because the
 * two columns are written differently (see migration 0020); callers that do not
 * care omit it.
 *
 * Returns null for a missing or unparseable instant rather than "Invalid Date".
 */
export function formatShortDate(
	iso: string | null | undefined,
	timeZone?: string,
): string | null {
	if (!iso) return null;
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return null;
	return d.toLocaleDateString(TIME_LOCALE, {
		timeZone,
		month: "short",
		day: "numeric",
	});
}

// The English ordinal for a day of the month. Days run 1-31, so 11-13 is the
// only band where the tens digit overrides the ones ("11th", not "11st").
function dayOrdinal(day: number): string {
	if (day >= 11 && day <= 13) return "th";
	switch (day % 10) {
		case 1:
			return "st";
		case 2:
			return "nd";
		case 3:
			return "rd";
		default:
			return "th";
	}
}

/**
 * A day in the long "October 10th, 2026" form, on the pinned locale for the
 * reason formatShortDate pins it.
 *
 * Intl has no ordinal day, so the day is read back out of formatToParts and
 * given its suffix here. Out of the PARTS rather than off the Date, because
 * `getDate()` answers in the viewer's zone whatever `timeZone` asked for — so
 * taking the number from anywhere else is how the suffix ends up on a
 * different day than the month and year beside it.
 *
 * `timeZone` names the clock the day is read on, as in formatShortDate.
 *
 * Returns null for a missing or unparseable instant rather than "Invalid Date".
 */
export function formatLongDate(
	iso: string | null | undefined,
	timeZone?: string,
): string | null {
	if (!iso) return null;
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return null;
	const parts = new Intl.DateTimeFormat(TIME_LOCALE, {
		timeZone,
		month: "long",
		day: "numeric",
		year: "numeric",
	}).formatToParts(d);
	const value = (type: Intl.DateTimeFormatPartTypes): string =>
		parts.find((part) => part.type === type)?.value ?? "";
	const day = Number(value("day"));
	return `${value("month")} ${day}${dayOrdinal(day)}, ${value("year")}`;
}

/**
 * Relative "in X" / "X ago" string for a scheduled instant, matching Discord's
 * `<t:…:R>` style: "in 2 days", "in 5 hours", "in 30 minutes", "3 days ago".
 * Computed at render time from the current clock — not a live-ticking countdown
 * (it refreshes whenever the surface re-renders, e.g. reopening the popover).
 * The unit steps up as the gap widens (minutes → hours → days → months →
 * years), always picking the coarsest unit that still reads naturally.
 *
 * Days are counted on `zone`'s CALENDAR, not as elapsed 24-hour blocks (see
 * {@link calendarDayDiff}). Bucketing the raw duration made "in 2 days" mean
 * "36 to 60 hours away" — a band wide enough that two matches 23 hours apart,
 * on different days, both landed in it, while the nearer one was in fact
 * tomorrow. The zone is the caller's because this line sits under an absolute
 * time: it has to count on the same calendar that time is printed in, or the
 * subtext contradicts the date directly above it.
 *
 * The locale is pinned to {@link TIME_LOCALE} like every other time surface.
 * Following the device's instead meant a viewer whose locale ships no CLDR
 * relative-time data (bm, ig, oc, xh, su, …) fell through to the CLDR root
 * pattern and read a bare "+2 d" / "+17 h".
 *
 * @param iso - ISO-8601 instant string, or null/undefined
 * @param zone - the calendar to count days on: "utc" for the canonical UTC
 *   clock, "local" for the viewer's
 * @returns e.g. "in 2 days", or "" when the input is empty/invalid
 */
export function formatRelativeToNow(
	iso: string | null | undefined,
	zone: "utc" | "local",
): string {
	if (!iso) return "";
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return "";
	const now = new Date();
	const diffMs = d.getTime() - now.getTime();
	const abs = Math.abs(diffMs);
	const MIN = 60_000;
	const HOUR = 60 * MIN;
	const DAY = 24 * HOUR;
	const rtf = new Intl.RelativeTimeFormat(TIME_LOCALE, { numeric: "auto" });
	if (abs < HOUR) return rtf.format(Math.round(diffMs / MIN), "minute");
	if (abs < DAY) return rtf.format(Math.round(diffMs / HOUR), "hour");
	if (abs < 30 * DAY) {
		const days = calendarDayDiff(now, d, zone);
		// A DST fall-back day runs 25 hours, so it can hold two instants a full
		// day apart on one calendar date. "today" would be absurd for something
		// past the 24-hour handoff, so step off zero in the gap's own direction.
		return rtf.format(days === 0 ? Math.sign(diffMs) : days, "day");
	}
	if (abs < 365 * DAY)
		return rtf.format(Math.round(diffMs / (30 * DAY)), "month");
	return rtf.format(Math.round(diffMs / (365 * DAY)), "year");
}

// ─── Character archetypes ────────────────────────────────────────────
//
// Old World models a character's archetype as a trait flagged bArchetype,
// stored under the trait's own id with an _ARCHETYPE suffix
// (TRAIT_SCHEMER_ARCHETYPE). Three things follow from that shape, and all
// three had grown their own copy of the suffix rule: the display name drops
// the suffix, the sprite ships under the bare trait id, and a character's
// trait list has to exclude the archetype so it isn't shown twice.
//
// Lives here rather than beside its callers because both the game-detail view
// (which the frozen web/ viewer symlinks) and the stats charts need it, and
// this module is already on both sides of that boundary.
//
// The Worker keeps its own copy of the suffix rule (cloud/src/stats/
// aggregate.ts) — cloud/ is a separate package with no shared module.

const ARCHETYPE_SUFFIX = /_ARCHETYPE$/;

/** True for the archetype trait itself, e.g. TRAIT_SCHEMER_ARCHETYPE. */
export function isArchetypeTrait(traitName: string): boolean {
	return ARCHETYPE_SUFFIX.test(traitName);
}

/**
 * Display name for an archetype: TRAIT_SCHEMER_ARCHETYPE → "Schemer".
 *
 * The baked name first, so an archetype reads as the game names it and this
 * cannot disagree with `traitName` (it did for `TRAIT_PRESET_ARCHETYPE`, which
 * the game calls "Preset Leader" and the suffix rule alone calls "Preset").
 * The suffix rule stays as the fallback rather than deferring to `traitName`'s:
 * it is what keeps an archetype from a patch newer than the baked snapshot
 * reading "Foo Archetype".
 */
export function formatArchetype(archetype: string): string {
	return (
		TRAIT_NAMES[archetype] ??
		formatEnum(archetype.replace(ARCHETYPE_SUFFIX, ""), "TRAIT_")
	);
}

/**
 * Sprite name for an archetype's glyph: TRAIT_SCHEMER_ARCHETYPE →
 * TRAIT_SCHEMER, which is how the art ships in the `traits` category.
 */
export function archetypeSpriteKey(archetype: string): string {
	return archetype.replace(ARCHETYPE_SUFFIX, "");
}

/**
 * Display label for a character's death_reason: the save writes localization
 * keys like TEXT_TRAIT_SEVERELY_ILL_M, so strip the TEXT_/TRAIT_ prefix and
 * the gendered _F/_M suffix before formatting ("Severely Ill").
 */
export function deathReasonLabel(reason: string): string {
	return formatEnum(
		reason.replace(/^TEXT_(TRAIT_)?/, "").replace(/_(F|M)$/, ""),
		"",
	);
}

/** A record board's value: whole from 1,000 up, one decimal below it. */
export function formatRecordValue(v: number): string {
	return Math.abs(v) >= 1000
		? Math.round(v).toLocaleString("en-US")
		: (Math.round(v * 10) / 10).toString();
}

/**
 * Who holds a record: the save's handle, else the nation. By truthiness,
 * because a single-player save records the human seat's name as "", not null.
 */
export function recordHolderLabel(
	name: string | null | undefined,
	nation: string | null | undefined,
): string {
	return name || (nation ? nationName(nation) : "?");
}
