// The interaction signature check, against a key pair generated here.

import { beforeAll, describe, expect, it } from "vitest";
import { verifyInteractionSignature } from "./verify";

const hex = (bytes: ArrayBuffer): string =>
	[...new Uint8Array(bytes)]
		.map((b) => b.toString(16).padStart(2, "0"))
		.join("");

const TIMESTAMP = "1700000000";
const BODY = '{"type":1}';

let publicKey: string;
let signature: string;

beforeAll(async () => {
	const pair = (await crypto.subtle.generateKey("Ed25519", true, [
		"sign",
		"verify",
	])) as CryptoKeyPair;
	publicKey = hex(
		(await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer,
	);
	signature = hex(
		await crypto.subtle.sign(
			"Ed25519",
			pair.privateKey,
			new TextEncoder().encode(TIMESTAMP + BODY),
		),
	);
});

describe("verifyInteractionSignature", () => {
	it("accepts the signature over the timestamp and the body", async () => {
		expect(
			await verifyInteractionSignature(publicKey, signature, TIMESTAMP, BODY),
		).toBe(true);
	});

	it("refuses a changed body or timestamp", async () => {
		expect(
			await verifyInteractionSignature(
				publicKey,
				signature,
				TIMESTAMP,
				'{"type":2}',
			),
		).toBe(false);
		expect(
			await verifyInteractionSignature(
				publicKey,
				signature,
				"1700000001",
				BODY,
			),
		).toBe(false);
	});

	it("refuses a missing header", async () => {
		expect(
			await verifyInteractionSignature(publicKey, null, TIMESTAMP, BODY),
		).toBe(false);
		expect(
			await verifyInteractionSignature(publicKey, signature, null, BODY),
		).toBe(false);
	});

	it("refuses a signature that is not 64 bytes of hex", async () => {
		for (const malformed of ["", "zz".repeat(64), signature.slice(2)]) {
			expect(
				await verifyInteractionSignature(publicKey, malformed, TIMESTAMP, BODY),
			).toBe(false);
		}
	});

	it("refuses when the configured key is not 32 bytes of hex", async () => {
		expect(
			await verifyInteractionSignature("not-a-key", signature, TIMESTAMP, BODY),
		).toBe(false);
	});
});
