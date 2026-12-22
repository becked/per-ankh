// Value rosters, display names and icons for the catalog's enum columns.
//
// The Worker's catalog names a vocabulary; this resolves it. The rosters and
// their names are $lib/query/vocabulary-rosters, which the Worker's ask
// endpoint imports too, so the values a picker offers are the values a model
// answer may name. The labels are $lib/query/value-labels, which the Worker
// imports for the Discord bot's replies. This module adds the pictures, which
// only the site draws. So the allowlist stays server-side — a value is bound
// either way, and a token that names nothing selects nothing — and the
// pictures live here.
//
// Two sources, because that is where the data already is. A zType roster is
// baked into this bundle and resolved here. A tournament's name is in D1 and
// nowhere in $lib/generated, so the Worker serves that roster with the catalog
// (`rosters`, cloud/src/query/catalog.ts) and `rosterFor` reads it from
// there — the same rule, applied the other way round.
//
// Every vocabulary here carries a roster, and a served one with no entries is
// not a vocabulary at all (vocabularyFor): either way, the builder offers a
// picker where a vocabulary resolves and a typed token where none does.

import { getSpritePath } from "$lib/game-detail/helpers";
import { archetypeSpriteKey } from "$lib/utils/formatting";
import { rosterFor, type ServedRosters } from "./value-labels";
import {
	VOCABULARY_ROSTERS,
	type VocabularyRoster,
} from "./vocabulary-rosters";

export interface Vocabulary extends VocabularyRoster {
	// The game's own picture for one value, where the art ships: the sprite for
	// a zType, the account's avatar for a served identity roster. Null for a
	// value inside a vocabulary that has art but not for this one — the bonus
	// and upgrade cards in `tech` are the case — and the whole function is
	// absent from a vocabulary with no art at all, which is what tells a surface
	// whether to reserve room for icons in that column.
	icon?: (value: string) => string | null;
}

// The picture for each vocabulary that has one. A vocabulary absent here has
// no art, and the builder reserves no room for an icon in its column.
const ICONS: Readonly<
	Partial<Record<string, (value: string) => string | null>>
> = {
	nation: (value) => getSpritePath("crests", value),
	// A wonder's 2D icon is the improvement's, which is filed under its
	// zIconName rather than its zType — the indirection getSpritePath applies.
	wonder: (value) => getSpritePath("improvements", value),
	law: (value) => getSpritePath("laws", value),
	// The trimmed-and-squared glyph, which is the copy a tournament match row
	// draws beside a seat (MatchTable) — so an archetype reads the same here
	// as it does there. The key is the trait without its _ARCHETYPE suffix.
	archetype: (value) =>
		getSpritePath("traits-trimmed", archetypeSpriteKey(value)),
	// The four level glyphs ship in the icons set, named by the level itself.
	culture_level: (value) => getSpritePath("icons", value),
	// Null for the bonus and upgrade cards the picker doesn't offer but a
	// grouping still returns — 14 of the 121 values and 347 of the 78,733 rows
	// in the 2026-11-10 snapshot ship no art of their own.
	tech: (value) => getSpritePath("techs", value),
	// The painted portrait rather than the `__ICON` glyph. The glyph is the
	// Military rail's marker, where it replaces a colored dot and 3 of the
	// 91 units ship none; here the box is a value's picture beside its name,
	// which is the slot a crest and an improvement icon fill too, and 90 of
	// the 91 have a portrait.
	unit: (value) => getSpritePath("units", value),
	// A class's crest is filed under the archetype of the same name
	// (FAMILYCLASS_LANDOWNERS → crests/CREST_ARCHETYPE_LANDOWNERS), which is
	// the key the family charts on /stats read it under too.
	family_class: (value) =>
		getSpritePath("crests", value.replace(/^FAMILYCLASS_/, "ARCHETYPE_")),
};

const VOCABULARIES: Readonly<Record<string, Vocabulary>> = Object.fromEntries(
	Object.entries(VOCABULARY_ROSTERS).map(([name, roster]) => {
		const icon = ICONS[name];
		return [name, icon ? { ...roster, icon } : roster];
	}),
);

/**
 * The vocabulary a column names, with its icons: `rosterFor`
 * (./value-labels) plus the picture for each value, where there is one.
 */
export function vocabularyFor(
	name: string | undefined,
	served: ServedRosters = {},
): Vocabulary | null {
	if (name === undefined) return null;
	const baked = VOCABULARIES[name];
	if (baked) return baked;
	const labels = rosterFor(name, served);
	if (!labels) return null;
	// Icons only where the Worker sent some. The player roster carries an avatar
	// per account; the tournament roster carries none, and leaving `icon` off
	// there is what keeps a column of tournament names from reserving room for a
	// picture that never arrives.
	const roster = served[name] ?? [];
	if (!roster.some((o) => o.icon !== undefined)) return labels;
	const icons = new Map(roster.map((o) => [o.value, o.icon ?? null]));
	return { ...labels, icon: (value) => icons.get(value) ?? null };
}
