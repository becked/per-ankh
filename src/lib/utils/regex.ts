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
