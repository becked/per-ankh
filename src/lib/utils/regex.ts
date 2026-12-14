// A string with every regex metacharacter escaped, so it matches itself
// inside a RegExp source. Shared by the momentum panel and the Worker, which
// imports it by relative path, so keep it dependency-free.
export function escapeRegExp(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Where a clause of a momentum summary sentence ends: a comma, semicolon,
// colon, full stop, "!" or "?" before a space or the text's end, or an em
// dash. The comma in 1,140 and the point in 28.0 do not end one. The panel
// gives a number the dimension named in its clause, and the Worker's lead
// check reads a claim's side and turn in its clause, so both split a sentence
// here.
export const CLAUSE_END = /[,;:.!?](?=\s|$)|—/g;

// A player link in an event-log row's text, capturing the player's xml id. A
// game build writes one of two forms: 7 of the 58 two-human saves in
// test-data/saves/ write HELP_PLAYER where the rest write HELP_SELECT_PLAYER.
// Read by the parser's theology history and by the Worker's momentum summary.
export const LINKED_PLAYER = /HELP_(?:SELECT_)?PLAYER,(\d+)\b/;
