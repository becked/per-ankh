// Kebab-case slugify: lowercase, every run of non-alphanumerics collapsed to a
// single hyphen, leading/trailing hyphens trimmed.
//
// Shared so that slugs made in different trees come from ONE function and
// can't drift on how they slug, such as the runtime anchor from atlasAnchor()
// ($lib/tournament/map-script-options) and the baked atlas pool's anchors
// (scripts/lib/atlas-pool.ts). A script imports this by relative path, so
// keep it dependency-free — it must load under tsx outside the SvelteKit
// build.
export function slugify(s: string): string {
	return s
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "");
}
