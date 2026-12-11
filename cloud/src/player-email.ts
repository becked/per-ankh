// Blanks the `Email` attribute of every `<Player>` in a save ZIP served to
// someone other than its owner: GET /v1/games/:id/download for a public game
// read by another user, and GET /v1/challenges/:number/map (readZipDownload in
// games.ts). R2 keeps the archive as uploaded. The game writes each player's
// address into the save:
// `pWriter.WriteAttributeString("Email", getPlayerEmail())` in
// `Player.writeGameXML` (Player.cs:2461), the only Email writer in the game
// source.
//
// The value is blanked and the attribute kept. The game initializes the field
// to "" (`mzEmailAddress` in the `NetworkData` constructor, Player.cs:409) and
// reads the attribute back on load
// (`Player.readGameXML`, Player.cs:3652), so `Email=""` is what a save with no
// address already looks like.
//
// The scan works on the entry's bytes rather than on a decoded string, so every
// byte outside the blanked values comes back as it was, a UTF-8 BOM included.
// The browser decodes the entry as UTF-8 (`strFromU8` in
// src/lib/parser/extract-zip.ts), and in UTF-8 the ASCII bytes the scan matches
// (`<`, `=`, quotes, whitespace) never occur inside a multi-byte character.
//
// A Worker isolate has 128 MB, and an archive the browser parser accepts can
// hold up to MAX_UNCOMPRESSED (100 MB) of XML, so the XML is never held whole:
// it is inflated in pieces, scanned, and deflated again as it goes. This
// refuses an archive past that limit. The rewritten archive is held whole,
// once. The rewrite is synchronous, so streaming its pieces out would hold
// them all in the stream's queue anyway, and the whole archive gives the
// response its Content-Length.

import { Inflate, Zip, ZipDeflate, strFromU8 } from "fflate";

import {
	MAX_ENTRIES,
	MAX_UNCOMPRESSED,
} from "../../src/lib/parser/extract-zip";

// Fixed so that blanking the same archive twice gives identical bytes.
const REZIP_LEVEL = 6;

// Compressed bytes handed to the inflater per push. Deflate expands at most
// ~1032:1, so one push can never produce more than ~17 MB.
const INFLATE_CHUNK = 16 * 1024;

export class SaveArchiveError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "SaveArchiveError";
	}
}

// Returns `zip` itself when no `<Player>` carries a non-empty Email. Otherwise
// returns a new archive with the same entries in the same order, under the same
// names and modification times, each deflated at REZIP_LEVEL.
export function blankPlayerEmails(zip: Uint8Array): Uint8Array {
	const entries = readCentralDirectory(zip);
	const budget = { left: MAX_UNCOMPRESSED };

	// First pass: find out whether there is anything to blank, without
	// building an archive that would be thrown away.
	let found = false;
	for (const entry of entries) {
		if (!isXml(entry.name)) continue;
		const scanner = new PlayerEmailScanner();
		inflateEntry(zip, entry, budget, (piece) => scanner.feed(piece));
		if (scanner.found > 0) {
			found = true;
			break;
		}
	}
	if (!found) return zip;

	// The rewrite runs twice. The first run only measures the output, so the
	// second can write it into one buffer of that size. Collecting the pieces
	// and joining them would hold the archive twice. Both runs give the same
	// bytes because the output is deterministic: REZIP_LEVEL, and the same
	// entries, names and modification times.
	let total = 0;
	rewriteArchive(zip, entries, (piece) => {
		total += piece.length;
	});
	const result = new Uint8Array(total);
	let at = 0;
	rewriteArchive(zip, entries, (piece) => {
		if (at + piece.length <= total) result.set(piece, at);
		at += piece.length;
	});
	if (at !== total) {
		throw new SaveArchiveError(
			`Archive rewrite gave ${total} bytes, then ${at}`,
		);
	}
	return result;
}

// Writes the archive with every Player Email blanked, handing its bytes to
// `onData` in order.
function rewriteArchive(
	zip: Uint8Array,
	entries: Entry[],
	onData: (piece: Uint8Array) => void,
): void {
	const budget = { left: MAX_UNCOMPRESSED };
	const errors: Error[] = [];
	try {
		const out = new Zip((err, data) => {
			if (err) errors.push(err);
			else onData(data);
		});
		for (const entry of entries) {
			const file = new ZipDeflate(entry.name, { level: REZIP_LEVEL });
			file.mtime = entry.mtime;
			out.add(file);
			const write = (piece: Uint8Array) => file.push(piece);
			if (isXml(entry.name)) {
				const scanner = new PlayerEmailScanner();
				inflateEntry(zip, entry, budget, (piece) => scanner.feed(piece, write));
			} else {
				inflateEntry(zip, entry, budget, write);
			}
			file.push(new Uint8Array(0), true);
		}
		out.end();
	} catch (e) {
		if (e instanceof SaveArchiveError) throw e;
		errors.push(e instanceof Error ? e : new Error(String(e)));
	}
	if (errors.length > 0) {
		throw new SaveArchiveError(`Cannot rewrite archive: ${errors[0].message}`);
	}
}

// The same entries the browser reads: extract-zip.ts takes the one whose name
// ends in .xml.
function isXml(name: string): boolean {
	return name.toLowerCase().endsWith(".xml");
}

interface Entry {
	name: string;
	mtime: Date;
	method: number;
	compressedSize: number;
	dataStart: number;
}

// The archive's entries, read from the central directory the way fflate's
// `unzipSync` reads them, so this accepts the archives the browser accepts:
// names decoded as UTF-8 when general-purpose flag bit 11 is set and Latin-1
// otherwise, sizes and offsets taken from the Zip64 records where present.
//
// The DOS date and time become a local-time Date because fflate writes them
// back with the local-time getters (`wzh`). The Worker runs in UTC, where every
// valid DOS time round-trips to the same bytes.
function readCentralDirectory(zip: Uint8Array): Entry[] {
	const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
	const u16 = (at: number) => view.getUint16(at, true);
	const u32 = (at: number) => view.getUint32(at, true);
	const u64 = (at: number) => u32(at) + u32(at + 4) * 0x1_0000_0000;
	const inBounds = (at: number, length: number) =>
		at >= 0 && at + length <= zip.byteLength;

	let eocd = zip.byteLength - 22;
	const lowest = Math.max(0, zip.byteLength - 65558);
	while (eocd >= lowest && u32(eocd) !== 0x06054b50) eocd--;
	if (eocd < lowest) throw new SaveArchiveError("Not a ZIP archive");
	let count = u16(eocd + 10);
	let p = u32(eocd + 16);
	if (inBounds(eocd - 20, 20) && u32(eocd - 20) === 0x07064b50) {
		const eocd64 = u64(eocd - 12);
		if (inBounds(eocd64, 56) && u32(eocd64) === 0x06064b50) {
			count = u64(eocd64 + 32);
			p = u64(eocd64 + 48);
		}
	}
	if (count > MAX_ENTRIES) {
		throw new SaveArchiveError(`Too many entries: ${count} > ${MAX_ENTRIES}`);
	}

	const entries: Entry[] = [];
	let declared = 0;
	for (let i = 0; i < count; i++) {
		if (!inBounds(p, 46) || u32(p) !== 0x02014b50) {
			throw new SaveArchiveError("Malformed central directory");
		}
		const flags = u16(p + 8);
		const method = u16(p + 10);
		const time = u16(p + 12);
		const date = u16(p + 14);
		let compressedSize = u32(p + 20);
		let size = u32(p + 24);
		const nameLength = u16(p + 28);
		const extraLength = u16(p + 30);
		const commentLength = u16(p + 32);
		let offset = u32(p + 42);
		if (!inBounds(p + 46, nameLength + extraLength)) {
			throw new SaveArchiveError("Malformed central directory");
		}
		const name = strFromU8(
			zip.subarray(p + 46, p + 46 + nameLength),
			!(flags & 0x0800),
		);

		// Zip64 extended information: each field present only when its
		// 32-bit slot above is saturated, in this order. A field that runs past
		// the extra data is refused here, because reading it could run past the
		// archive too.
		const extraEnd = p + 46 + nameLength + extraLength;
		for (let x = p + 46 + nameLength; x + 4 <= extraEnd; x += 4 + u16(x + 2)) {
			if (u16(x) !== 0x0001) continue;
			let f = x + 4;
			const next = () => {
				if (f + 8 > extraEnd) {
					throw new SaveArchiveError("Malformed Zip64 extra field");
				}
				f += 8;
				return u64(f - 8);
			};
			if (size === 0xffffffff) size = next();
			if (compressedSize === 0xffffffff) compressedSize = next();
			if (offset === 0xffffffff) offset = next();
			break;
		}

		if (method !== 0 && method !== 8) {
			throw new SaveArchiveError(`Unknown compression method ${method}`);
		}
		declared += size;
		if (declared > MAX_UNCOMPRESSED) {
			throw new SaveArchiveError(
				`Uncompressed size over ${MAX_UNCOMPRESSED} bytes`,
			);
		}
		if (!inBounds(offset, 30) || u32(offset) !== 0x04034b50) {
			throw new SaveArchiveError("Malformed local header");
		}
		const dataStart = offset + 30 + u16(offset + 26) + u16(offset + 28);
		if (!inBounds(dataStart, compressedSize)) {
			throw new SaveArchiveError("Truncated entry");
		}

		entries.push({
			name,
			mtime: new Date(
				1980 + (date >> 9),
				((date >> 5) & 0x0f) - 1,
				date & 0x1f,
				time >> 11,
				(time >> 5) & 0x3f,
				(time & 0x1f) * 2,
			),
			method,
			compressedSize,
			dataStart,
		});
		p = extraEnd + commentLength;
	}
	return entries;
}

// Hands an entry's uncompressed bytes to `onPiece` in order. `budget` is shared
// across the archive's entries: the declared sizes are checked up front, and
// this checks what the data actually inflates to, which a crafted header can
// understate.
function inflateEntry(
	zip: Uint8Array,
	entry: Entry,
	budget: { left: number },
	onPiece: (piece: Uint8Array) => void,
): void {
	const data = zip.subarray(
		entry.dataStart,
		entry.dataStart + entry.compressedSize,
	);
	const take = (piece: Uint8Array) => {
		budget.left -= piece.length;
		if (budget.left < 0) {
			throw new SaveArchiveError(
				`Uncompressed size over ${MAX_UNCOMPRESSED} bytes`,
			);
		}
		if (piece.length > 0) onPiece(piece);
	};
	if (entry.method === 0) {
		take(data);
		return;
	}
	const inflater = new Inflate(take);
	try {
		if (data.length === 0) inflater.push(data, true);
		for (let at = 0; at < data.length; at += INFLATE_CHUNK) {
			const end = Math.min(at + INFLATE_CHUNK, data.length);
			inflater.push(data.subarray(at, end), end === data.length);
		}
	} catch (e) {
		if (e instanceof SaveArchiveError) throw e;
		throw new SaveArchiveError(
			`Cannot inflate entry: ${e instanceof Error ? e.message : String(e)}`,
		);
	}
}

const LT = 0x3c; // <
const GT = 0x3e; // >
const SLASH = 0x2f;
const EQ = 0x3d;
const DQUOTE = 0x22;
const SQUOTE = 0x27;
const PLAYER = new TextEncoder().encode("Player");
const EMAIL = new TextEncoder().encode("Email");

function isSpace(b: number): boolean {
	return b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d;
}

const State = {
	Text: 0,
	// After `<`, matching "Player"; `matched` counts the bytes matched.
	TagName: 1,
	// After "<Player", which must be followed by whitespace, `>` or `/`.
	TagNameEnd: 2,
	// Inside a `<Player` start tag, between attributes.
	Tag: 3,
	AttrName: 4,
	AfterAttrName: 5,
	BeforeValue: 6,
	Value: 7,
} as const;
type State = (typeof State)[keyof typeof State];

// Finds every non-empty Email attribute value on a `<Player` start tag in XML
// that arrives in pieces, and passes the XML on to `emit` with those values
// removed. A start tag that stops parsing as `name="value"` pairs is left at
// the byte where it stopped, and that byte is read again as text.
//
// Exported for the test: blankPlayerEmails feeds it in the inflater's pieces,
// so a test through it can't put a piece boundary inside a tag or a value.
export class PlayerEmailScanner {
	// Non-empty Email values seen so far.
	found = 0;
	private state: State = State.Text;
	private matched = 0;
	private nameIsEmail = false;
	private quote = 0;
	private valueIsEmail = false;
	private dropping = false;

	feed(piece: Uint8Array, emit?: (kept: Uint8Array) => void): void {
		let keepFrom = this.dropping ? -1 : 0;
		let i = 0;
		while (i < piece.length) {
			const b = piece[i];
			switch (this.state) {
				case State.Text: {
					const next = piece.indexOf(LT, i);
					if (next === -1) {
						i = piece.length;
						continue;
					}
					this.state = State.TagName;
					this.matched = 0;
					i = next + 1;
					continue;
				}
				case State.TagName:
					if (b !== PLAYER[this.matched]) {
						this.state = State.Text;
						continue;
					}
					if (++this.matched === PLAYER.length) this.state = State.TagNameEnd;
					i++;
					continue;
				case State.TagNameEnd:
					this.state =
						isSpace(b) || b === GT || b === SLASH ? State.Tag : State.Text;
					continue;
				case State.Tag:
					if (isSpace(b)) {
						i++;
						continue;
					}
					if (b === GT || b === SLASH || b === EQ) {
						this.state = State.Text;
						continue;
					}
					this.state = State.AttrName;
					this.matched = 0;
					this.nameIsEmail = true;
					continue;
				case State.AttrName:
					if (isSpace(b)) {
						this.state = State.AfterAttrName;
						i++;
						continue;
					}
					if (b === EQ) {
						this.state = State.BeforeValue;
						i++;
						continue;
					}
					if (b === GT || b === SLASH) {
						this.state = State.Text;
						continue;
					}
					this.nameIsEmail &&= b === EMAIL[this.matched];
					this.matched++;
					i++;
					continue;
				case State.AfterAttrName:
					if (isSpace(b)) {
						i++;
						continue;
					}
					if (b === EQ) {
						this.state = State.BeforeValue;
						i++;
						continue;
					}
					this.state = State.Text;
					continue;
				case State.BeforeValue:
					if (isSpace(b)) {
						i++;
						continue;
					}
					if (b !== DQUOTE && b !== SQUOTE) {
						this.state = State.Text;
						continue;
					}
					this.state = State.Value;
					this.quote = b;
					this.valueIsEmail = this.nameIsEmail && this.matched === EMAIL.length;
					i++;
					continue;
				case State.Value:
					if (b === this.quote) {
						if (this.dropping) {
							this.dropping = false;
							keepFrom = i;
						}
						this.state = State.Tag;
					} else if (this.valueIsEmail && !this.dropping) {
						this.dropping = true;
						this.found++;
						if (emit && i > keepFrom) emit(piece.subarray(keepFrom, i));
						keepFrom = -1;
					}
					i++;
					continue;
			}
		}
		if (emit && !this.dropping && keepFrom < piece.length) {
			emit(piece.subarray(keepFrom));
		}
	}
}
