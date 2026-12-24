// The signature check on a Discord interaction (issue #520).
//
// Discord signs each request with the application's Ed25519 key. The signed
// message is the `X-Signature-Timestamp` header followed by the raw body, and
// the signature is the `X-Signature-Ed25519` header, in hex. Discord sends
// invalid signatures on purpose as routine checks, and removes the endpoint
// URL from an application that accepts one.

export const SIGNATURE_HEADER = "X-Signature-Ed25519";
export const TIMESTAMP_HEADER = "X-Signature-Timestamp";

const SIGNATURE_BYTES = 64;
const PUBLIC_KEY_BYTES = 32;

// Null for anything that is not `length` bytes of hex.
function hexBytes(hex: string, length: number): Uint8Array | null {
	if (hex.length !== length * 2 || !/^[0-9a-f]+$/i.test(hex)) return null;
	const bytes = new Uint8Array(length);
	for (let i = 0; i < length; i++) {
		bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
	}
	return bytes;
}

// The imported key, by its hex. One application per environment, so one entry
// per isolate.
const keys = new Map<string, Promise<CryptoKey>>();

function importKey(publicKeyHex: string): Promise<CryptoKey> | null {
	const cached = keys.get(publicKeyHex);
	if (cached) return cached;
	const bytes = hexBytes(publicKeyHex, PUBLIC_KEY_BYTES);
	if (!bytes) return null;
	const key = crypto.subtle.importKey(
		"raw",
		bytes,
		{ name: "Ed25519" },
		false,
		["verify"],
	);
	keys.set(publicKeyHex, key);
	return key;
}

// Whether `signatureHex` is the application's signature over the timestamp and
// body. False for a missing or malformed header, and for a public key that is
// not 32 bytes of hex.
export async function verifyInteractionSignature(
	publicKeyHex: string,
	signatureHex: string | null,
	timestamp: string | null,
	body: string,
): Promise<boolean> {
	if (!signatureHex || !timestamp) return false;
	const signature = hexBytes(signatureHex, SIGNATURE_BYTES);
	if (!signature) return false;
	const key = importKey(publicKeyHex);
	if (!key) return false;
	return crypto.subtle.verify(
		"Ed25519",
		await key,
		signature,
		new TextEncoder().encode(timestamp + body),
	);
}
