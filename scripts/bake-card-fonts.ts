// Bake the two static Inter instances the OG card's rasterizer needs, from
// the same variable WOFF2 the app serves.
//
// SOURCE: static/fonts/InterVariable-latin-opsz.woff2 — the face src/app.css
// declares for the whole UI, and the one the card is a render of. Checked in,
// so this baker needs neither a pinacotheca checkout nor Reference/XML.
//
// WHY A BAKE AND NOT THE WOFF2 ITSELF: resvg takes font bytes through
// `font.fontBuffers` and reads WOFF2 fine, but it has no variable-font
// support — a variable face renders at its default instance whatever
// `font-weight` the SVG asks for, so bold and regular come out identical.
// (Verified against @resvg/resvg-wasm 2.6.2 before this baker existed.)
// Pinning `wght` produces a genuinely static face per weight, and harfbuzz
// writes the pinned weight into OS/2 usWeightClass, which is what lets resvg
// pick between the two from `font-weight`.
//
// THE TWO WEIGHTS are the two the card draws: 400 for the save-date chip and
// 700 for everything else (RecentSaveCard.svelte — every other string in it is
// `font-bold`).
//
// `opsz` is pinned at its own default, 14. Inter's optical-size axis starts
// there and Chrome drives it from font-size, so the browser renders the card's
// 10-14px type at exactly opsz 14 too; the card's larger type is the only
// place the two diverge, by the tracking difference src/app.css measures
// (1.6% at 16px). Pinning it is what drops `fvar`/`gvar` and makes the output
// a plain static TTF.
//
// THE CHARACTER SET is read off the source font rather than guessed: the
// subset keeps every codepoint the WOFF2 covers, so the Worker draws exactly
// what the browser would. A codepoint outside it has no fallback face in the
// Worker (`loadSystemFonts: false`) and renders blank — the same set the
// browser would hand to its platform fallback.
//
// THE WORDMARK. The guide card (cloud/src/og-card/guide-card-svg.ts) draws
// the header's "𓉑 Per Ankh" (src/lib/ui/Wordmark.svelte). Its hieroglyph is
// outside Inter, and the browser draws it from NotoSansEgyptianHieroglyphs-Regular,
// the face src/app.css declares for that block. Rather than a third face in
// every render, the one glyph is baked as an outline: an SVG path in the
// face's own units, which the card scales and flips onto its baseline. The
// card also needs the wordmark's width, for the orange rule under it, so the
// glyph's advance, and those of the space after it and "Per Ankh" in the 700
// face, are measured here too. Like the date pill's width (og-card/svg.ts),
// that is the width of a fixed string, measured once rather than per card.
//
// OUTPUT: cloud/src/generated/card-fonts.ts (checked in, self-contained).
// Base64 rather than two .ttf files: the Worker reads them as bytes at module
// scope, a generated TS module is the shape every other `cloud/src/generated/`
// entry already has, and it needs no `[[rules]]` block in wrangler.toml to
// bundle.
//
// Run: npm run bake:card-fonts

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import * as fontkit from "fontkit";
import { format as prettierFormat, resolveConfig } from "prettier";
import subsetFont from "subset-font";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..");
const SOURCE_WOFF2 = resolve(
	REPO_ROOT,
	"static/fonts/InterVariable-latin-opsz.woff2",
);
const WORDMARK_WOFF2 = resolve(
	REPO_ROOT,
	"static/fonts/NotoSansEgyptianHieroglyphs-Regular.woff2",
);
const OUTPUT_TS = resolve(REPO_ROOT, "cloud/src/generated/card-fonts.ts");

// Wordmark.svelte's text: the hieroglyph, a space, then the name.
const WORDMARK_GLYPH = 0x13251;
const WORDMARK_TEXT = "Per Ankh";

// The axis values each instance pins. `opsz` is the axis default; `wght` is
// the card's two weights.
const OPTICAL_SIZE = 14;
const WEIGHTS = [400, 700] as const;

function base64(bytes: Uint8Array): string {
	return Buffer.from(bytes).toString("base64");
}

// Every codepoint the source face maps, as the string subset-font takes.
// Surrogate halves are not codepoints and `characterSet` does not emit them;
// anything outside the BMP still round-trips through `fromCodePoint`.
function sourceCharacterSet(woff2: Buffer): string {
	const font = fontkit.create(woff2);
	if (!("characterSet" in font)) {
		throw new Error(
			`bake-card-fonts: ${SOURCE_WOFF2} is a font collection, not a single face`,
		);
	}
	return font.characterSet.map((cp) => String.fromCodePoint(cp)).join("");
}

// A string's advance in `font`, in em. Typed by the two members it reads:
// fontkit ships no type declarations.
function advanceEm(
	font: { unitsPerEm: number; layout(text: string): { advanceWidth: number } },
	text: string,
): number {
	return font.layout(text).advanceWidth / font.unitsPerEm;
}

interface Wordmark {
	glyphPath: string;
	glyphUnitsPerEm: number;
	glyphAdvance: number;
	text: string;
	spaceEm: number;
	textEm: number;
}

// The hieroglyph's outline and the wordmark's advances. `bold` is the baked
// 700 instance, the weight the header sets the wordmark in.
function measureWordmark(notoWoff2: Buffer, bold: Uint8Array): Wordmark {
	const noto = fontkit.create(notoWoff2);
	const inter = fontkit.create(Buffer.from(bold));
	if (!("glyphForCodePoint" in noto) || !("layout" in inter)) {
		throw new Error("bake-card-fonts: a wordmark face is a font collection");
	}
	const glyph = noto.glyphForCodePoint(WORDMARK_GLYPH);
	if (glyph.id === 0) {
		throw new Error(
			`bake-card-fonts: ${WORDMARK_WOFF2} has no glyph for U+${WORDMARK_GLYPH.toString(16).toUpperCase()}`,
		);
	}
	return {
		glyphPath: glyph.path.toSVG(),
		glyphUnitsPerEm: noto.unitsPerEm,
		glyphAdvance: glyph.advanceWidth,
		text: WORDMARK_TEXT,
		spaceEm: advanceEm(inter, " "),
		textEm: advanceEm(inter, WORDMARK_TEXT),
	};
}

async function main(): Promise<void> {
	for (const source of [SOURCE_WOFF2, WORDMARK_WOFF2]) {
		if (!existsSync(source)) {
			throw new Error(`bake-card-fonts: source font missing: ${source}`);
		}
	}
	const woff2 = await readFile(SOURCE_WOFF2);
	const chars = sourceCharacterSet(woff2);

	const instances: Array<{ weight: number; bytes: Uint8Array }> = [];
	for (const weight of WEIGHTS) {
		const bytes = await subsetFont(woff2, chars, {
			targetFormat: "sfnt",
			variationAxes: { wght: weight, opsz: OPTICAL_SIZE },
		});
		instances.push({ weight, bytes });
	}
	const bold = instances.find((i) => i.weight === 700);
	if (!bold) throw new Error("bake-card-fonts: no 700 instance");
	const wordmark = measureWordmark(await readFile(WORDMARK_WOFF2), bold.bytes);

	const lines: string[] = [];
	lines.push("// AUTO-GENERATED by scripts/bake-card-fonts.ts. Do not edit.");
	lines.push("// Run `npm run bake:card-fonts` to refresh from static/fonts/.");
	lines.push("");
	lines.push("// Static Inter instances for the OG card rasterizer, pinned at");
	lines.push(
		`// opsz ${OPTICAL_SIZE} and the weight named, base64-encoded. resvg has no variable-font`,
	);
	lines.push(
		"// support, so the two weights have to be two faces; both report family",
	);
	lines.push('// "Inter", and resvg picks between them on the SVG\'s');
	lines.push("// `font-weight`. See the baker for the full rationale.");
	lines.push(
		`// ${chars.length} codepoints each, the source WOFF2's whole coverage.`,
	);
	lines.push("");
	lines.push('export const CARD_FONT_FAMILY = "Inter";');
	lines.push("");
	for (const { weight, bytes } of instances) {
		lines.push(
			`// ${bytes.length.toLocaleString("en-US")} bytes before base64.`,
		);
		lines.push(
			`export const CARD_FONT_${weight}_BASE64 = ${JSON.stringify(base64(bytes))};`,
		);
		lines.push("");
	}
	lines.push(
		`// The header's wordmark for the guide card: U+${WORDMARK_GLYPH.toString(16).toUpperCase()} from`,
	);
	lines.push(
		"// NotoSansEgyptianHieroglyphs-Regular as a path in its own units, y up, origin",
	);
	lines.push(
		"// on the baseline at the glyph's start; then the advances, in em of the 700",
	);
	lines.push("// face, of the space after it and of the name.");
	lines.push(
		`export const CARD_WORDMARK = ${JSON.stringify(wordmark)} as const;`,
	);
	lines.push("");

	const config = await resolveConfig(OUTPUT_TS);
	const formatted = await prettierFormat(lines.join("\n"), {
		...config,
		parser: "typescript",
		filepath: OUTPUT_TS,
	});
	await mkdir(dirname(OUTPUT_TS), { recursive: true });
	if (existsSync(OUTPUT_TS)) {
		const existing = await readFile(OUTPUT_TS, "utf-8");
		if (existing === formatted) {
			console.log("bake-card-fonts: no changes");
			return;
		}
	}
	await writeFile(OUTPUT_TS, formatted);
	console.log(
		`bake-card-fonts: ${instances
			.map((i) => `wght ${i.weight} ${i.bytes.length} bytes`)
			.join(
				", ",
			)}, ${chars.length} codepoints → ${OUTPUT_TS.replace(REPO_ROOT + "/", "")}`,
	);
}

await main();
