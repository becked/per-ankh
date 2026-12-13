// Resolve the TextMeshPro markup Old World's English text carries into a plain
// display label: link(ZTYPE[,N]) entity references and icon(ZTYPE) glyphs
// become words, and rich-text tags are dropped. The shared stripMarkup() in
// $lib/utils/formatting leaves tier digits and never pluralizes, so it cannot
// produce "Control Four Libraries" or "Mercenary Chariots" on its own.
//
// Read by bake-goal-names (goal names) and bake-mercenary-events (event
// titles).

import { formatEnum } from "../../src/lib/utils/formatting.js";

// Resolve a markup zType (IMPROVEMENT_LIBRARY_2, CONCEPT_SPECIALIST, …) to its
// display word(s). formatEnum drops the prefix and any trailing tier digit, so
// IMPROVEMENT_LIBRARY_2 → "Library", MISSION_STEAL_RESEARCH → "Steal Research".
function resolveZType(zType: string): string {
	const underscore = zType.indexOf("_");
	const prefix = underscore >= 0 ? zType.slice(0, underscore + 1) : "";
	return formatEnum(zType, prefix);
}

// Pluralize the last word of a resolved entity name. OW's link(ZTYPE,N) uses a
// declension argument of 2 for the plural form, so "Library" → "Libraries",
// "Grove" → "Groves", "Specialist" → "Specialists".
function pluralize(name: string): string {
	const words = name.split(" ");
	const last = words[words.length - 1];
	if (!last) return name;
	let plural: string;
	if (/[^aeiou]y$/i.test(last)) plural = `${last.slice(0, -1)}ies`;
	else if (/(s|x|z|ch|sh)$/i.test(last)) plural = `${last}es`;
	else plural = `${last}s`;
	words[words.length - 1] = plural;
	return words.join(" ");
}

/**
 * The game's own text for a link(ZTYPE,N): the entity's name in form N, or
 * null where the caller has no text for that zType. English text stores the
 * forms of a name `~`-separated ("Axeman~an Axeman~Axemen"), and N picks one,
 * 0 when absent.
 */
export type LinkText = (zType: string, form: number) => string | null;

/**
 * A raw localized string as a clean display label: rich-text tags dropped,
 * link()/icon() entity references resolved to words, and a link whose
 * declension argument is ≥ 2 pluralized. `linkText` resolves a link from the
 * game's text first, and the formatted zType is the fallback.
 */
export function resolveTextMarkup(raw: string, linkText?: LinkText): string {
	return raw
		.replace(/<[^>]*>/g, "")
		.replace(/link\(([^)]*)\)/g, (_, content: string) => {
			const [zType, count] = content.split(",").map((s) => s.trim());
			const fromText = linkText?.(zType, count ? parseInt(count, 10) : 0);
			if (fromText) return fromText;
			const name = resolveZType(zType);
			return count && parseInt(count, 10) >= 2 ? pluralize(name) : name;
		})
		.replace(/icon\(([^)]*)\)/g, (_, content: string) =>
			resolveZType(content.split(",")[0].trim()),
		)
		.replace(/\s+/g, " ")
		.replace(/\s+([,.;:])/g, "$1")
		.trim();
}
