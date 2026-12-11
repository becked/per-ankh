import { strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";

import {
	blankPlayerEmails,
	PlayerEmailScanner,
	SaveArchiveError,
} from "./player-email";

const BOM = "﻿";
const MTIME = new Date(2025, 4, 13, 16, 57, 50);
const NAME = "OW-Save-Year12.xml";

function player(id: number, email: string): string {
	return `  <Player ID="${id}" Name="Seat ${id}" Email="${email}" OnlineID="7656">\r\n    <Nation>NATION_ROME</Nation>\r\n  </Player>\r\n`;
}

function save(...players: string[]): string {
	return `${BOM}<?xml version="1.0" encoding="utf-8"?>\r\n<Root GameId="g">\r\n${players.join("")}  <Team>\r\n    <PlayerTeam>0</PlayerTeam>\r\n  </Team>\r\n</Root>`;
}

function zipOf(xml: string, name = NAME): Uint8Array {
	return zipSync({ [name]: [strToU8(xml), { level: 6, mtime: MTIME }] });
}

function xmlOf(zip: Uint8Array): string {
	const entries = unzipSync(zip);
	const [entry] = Object.values(entries);
	return new TextDecoder("utf-8", { fatal: false, ignoreBOM: true }).decode(
		entry,
	);
}

function viewOf(zip: Uint8Array): DataView {
	return new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
}

// Offset of the end of central directory record.
function eocdOffset(view: DataView): number {
	let eocd = view.byteLength - 22;
	while (view.getUint32(eocd, true) !== 0x06054b50) eocd--;
	return eocd;
}

// Each central directory entry's name bytes and DOS time and date fields.
function centralEntries(zip: Uint8Array): { name: string; dos: number }[] {
	const view = viewOf(zip);
	const eocd = eocdOffset(view);
	const out: { name: string; dos: number }[] = [];
	let p = view.getUint32(eocd + 16, true);
	for (let i = 0; i < view.getUint16(eocd + 10, true); i++) {
		const nameLength = view.getUint16(p + 28, true);
		out.push({
			name: new TextDecoder().decode(zip.subarray(p + 46, p + 46 + nameLength)),
			dos: view.getUint32(p + 12, true),
		});
		p +=
			46 +
			nameLength +
			view.getUint16(p + 30, true) +
			view.getUint16(p + 32, true);
	}
	return out;
}

describe("blankPlayerEmails", () => {
	it("blanks one player's address and changes nothing else", () => {
		const zip = zipOf(save(player(0, "a@example.com")));
		const out = blankPlayerEmails(zip);
		expect(xmlOf(out)).toBe(save(player(0, "")));
	});

	it("blanks every player's address", () => {
		const zip = zipOf(
			save(
				player(0, "a@example.com"),
				player(1, ""),
				player(2, "c@example.org"),
			),
		);
		expect(xmlOf(blankPlayerEmails(zip))).toBe(
			save(player(0, ""), player(1, ""), player(2, "")),
		);
	});

	it("returns its input when every Email is already empty", () => {
		const zip = zipOf(save(player(0, ""), player(1, "")));
		expect(blankPlayerEmails(zip)).toBe(zip);
	});

	it("returns its input when no Player has an Email attribute", () => {
		const zip = zipOf(
			save('  <Player ID="0" Name="Seat 0">\r\n  </Player>\r\n'),
		);
		expect(blankPlayerEmails(zip)).toBe(zip);
	});

	it("gives identical bytes when it blanks the same archive twice", () => {
		const zip = zipOf(save(player(0, "a@example.com"), player(1, "b@x.io")));
		expect(blankPlayerEmails(zip)).toEqual(blankPlayerEmails(zip));
	});

	it("returns its own output unchanged", () => {
		const out = blankPlayerEmails(zipOf(save(player(0, "a@example.com"))));
		expect(blankPlayerEmails(out)).toBe(out);
	});

	it("keeps the BOM, the entry name and the modification time", () => {
		const name = "OW-Империя Маурьев-Year120.xml";
		const zip = zipOf(save(player(0, "a@example.com")), name);
		const out = blankPlayerEmails(zip);
		const [entry] = Object.values(unzipSync(out));
		expect([...entry.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
		expect(centralEntries(out)).toEqual(centralEntries(zip));
		expect(centralEntries(out)[0].name).toBe(name);
	});

	it("leaves Email on other elements and other attribute names alone", () => {
		const others =
			'  <PlayerTeam Email="t@example.com" />\r\n' +
			'  <Players Email="s@example.com" />\r\n' +
			'  <Player ID="1" XEmail="x@example.com" Emails="y@example.com" />\r\n';
		const zip = zipOf(save(player(0, "a@example.com"), others));
		expect(xmlOf(blankPlayerEmails(zip))).toBe(save(player(0, ""), others));
	});

	it("blanks a single-quoted value", () => {
		const zip = zipOf(save("  <Player ID='0' Email='a@example.com' />\r\n"));
		expect(xmlOf(blankPlayerEmails(zip))).toBe(
			save("  <Player ID='0' Email='' />\r\n"),
		);
	});

	it("refuses bytes that are not a ZIP archive", () => {
		expect(() => blankPlayerEmails(strToU8("not a zip"))).toThrow(
			SaveArchiveError,
		);
	});

	it("refuses an archive that declares more than the browser would inflate", () => {
		const zip = zipOf(save(player(0, "a@example.com")));
		const view = viewOf(zip);
		const central = view.getUint32(eocdOffset(view) + 16, true);
		view.setUint32(central + 24, 0xfffffffe, true);
		expect(() => blankPlayerEmails(zip)).toThrow(/Uncompressed size over/);
	});

	it("refuses a Zip64 extra field that runs past the end of the archive", () => {
		// The central directory entry ends at the end of the buffer, so its
		// 4-byte extra data is the end of central directory record's last 4
		// bytes: the high half of the directory offset (0x0001, the Zip64 id)
		// and the comment length (0, the field's data size). The saturated
		// uncompressed size sends the reader to that field for 8 bytes.
		const length = 65604;
		const zip = new Uint8Array(length);
		const view = viewOf(zip);
		const central = 65536;
		view.setUint32(central, 0x02014b50, true);
		view.setUint32(central + 24, 0xffffffff, true);
		view.setUint16(central + 28, 18, true);
		view.setUint16(central + 30, 4, true);
		const eocd = length - 22;
		view.setUint32(eocd, 0x06054b50, true);
		view.setUint16(eocd + 10, 1, true);
		view.setUint32(eocd + 16, central, true);
		expect(() => blankPlayerEmails(zip)).toThrow(/Malformed Zip64 extra field/);
	});
});

describe("PlayerEmailScanner", () => {
	// The archive arrives in inflated pieces, so a tag or a value can straddle
	// two of them. Feeding one byte at a time puts a boundary everywhere.
	it("gives the same output whatever the piece boundaries", () => {
		const xml = strToU8(
			save(player(0, "a@example.com"), player(1, ""), player(2, "c@x.io")),
		);
		const whole = new PlayerEmailScanner();
		const wholeOut: Uint8Array[] = [];
		whole.feed(xml, (kept) => wholeOut.push(kept.slice()));

		const split = new PlayerEmailScanner();
		const splitOut: Uint8Array[] = [];
		for (let i = 0; i < xml.length; i++) {
			split.feed(xml.subarray(i, i + 1), (kept) => splitOut.push(kept.slice()));
		}

		const join = (parts: Uint8Array[]) =>
			new TextDecoder("utf-8", { fatal: false, ignoreBOM: true }).decode(
				new Uint8Array(parts.flatMap((p) => [...p])),
			);
		expect(join(splitOut)).toBe(join(wholeOut));
		expect(join(wholeOut)).toBe(
			save(player(0, ""), player(1, ""), player(2, "")),
		);
		expect(split.found).toBe(2);
		expect(whole.found).toBe(2);
	});
});
