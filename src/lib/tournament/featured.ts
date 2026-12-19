// The tournament the site features. Hardcoded, as it has been since the home
// panel was a still image: the site runs one major event at a time, and picking
// "the current one" from the list is a guess the list can't make.
export const FEATURED_TOURNAMENT_SLUG = "2026-community-tournament";

// The tournament's name in the header's navigation bar. A constant rather than
// the tournament's own name, because the header has no tournament data and
// fetches none. The `nav` screen in tailwind.config.js is the narrowest window
// whose header row fits this label, so re-measure it when the label changes.
export const FEATURED_TOURNAMENT_LABEL = "2026 Community Tournament";
