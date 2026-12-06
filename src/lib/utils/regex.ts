// A string with every regex metacharacter escaped, so it matches itself
// inside a RegExp source. Shared by the momentum panel and the Worker, which
// imports it by relative path, so keep it dependency-free.
export function escapeRegExp(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
