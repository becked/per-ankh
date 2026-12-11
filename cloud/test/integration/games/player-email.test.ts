// R2 keeps a save ZIP as uploaded. GET /v1/games/:id/download blanks every
// Player Email when it serves the ZIP to someone other than the owner
// (readZipDownload in cloud/src/games.ts). The owner and the admin download
// get the stored bytes, because a bulk reparse posts them back and the dedup
// key is their hash.

import { applyD1Migrations, env } from "cloudflare:test";
import { unzipSync } from "fflate";
import { beforeAll, describe, expect, it } from "vitest";
import { expectErrorCode, expectOk } from "../../helpers/assertions";
import { makeSiteAdmin, makeUser, type TestUser } from "../../helpers/builders";
import { pollUntil } from "../../helpers/poll";
import { postMultipart, request } from "../../helpers/requests";
import { buildUploadFormData } from "../../helpers/save-blob";
import { blankPlayerEmails } from "../../../src/player-email";

beforeAll(async () => {
	await applyD1Migrations(env.SHARE_DB, env.TEST_MIGRATIONS);
});

const EMAILS = ["first@example.com", "second@example.org"];

// Uploads a save as `owner`, makes the game public, and returns its id with
// the ZIP bytes the upload posted.
async function publicGame(
	owner: TestUser,
	playerEmails?: readonly string[],
): Promise<{ gameId: string; posted: Uint8Array }> {
	const form = await buildUploadFormData({ winnerIndex: 0, playerEmails });
	const posted = new Uint8Array(await (form.get("save") as Blob).arrayBuffer());
	const { game_id } = await expectOk<{ game_id: string }>(
		await postMultipart({ path: "/v1/games", form, as: owner }),
	);
	await env.SHARE_DB.prepare("UPDATE games SET is_public = 1 WHERE game_id = ?")
		.bind(game_id)
		.run();
	return { gameId: game_id, posted };
}

async function download(path: string, as: TestUser): Promise<Uint8Array> {
	const res = await request.get({ path, as });
	expect(res.status).toBe(200);
	const bytes = new Uint8Array(await res.arrayBuffer());
	expect(res.headers.get("Content-Length")).toBe(String(bytes.byteLength));
	return bytes;
}

function xmlOf(zip: Uint8Array): string {
	return new TextDecoder().decode(Object.values(unzipSync(zip))[0]);
}

// The metadata of each download event recorded for the game.
async function downloadEvents(gameId: string): Promise<unknown[]> {
	const { results } = await env.SHARE_DB.prepare(
		"SELECT metadata FROM events WHERE event_type = 'download' AND game_id = ?",
	)
		.bind(gameId)
		.all<{ metadata: string }>();
	return results.map((r) => JSON.parse(r.metadata));
}

describe("GET /v1/games/:id/download blanks Player Email for anyone but the owner", () => {
	it("serves another user the ZIP with every address blanked", async () => {
		const owner = await makeUser();
		const viewer = await makeUser();
		const { gameId, posted } = await publicGame(owner, EMAILS);

		const served = await download(`/v1/games/${gameId}/download`, viewer);
		expect(served).toEqual(blankPlayerEmails(posted));
		const xml = xmlOf(served);
		for (const email of EMAILS) expect(xml).not.toContain(email);
		expect(xml).toContain('Email=""');
	});

	it("keeps the uploaded bytes in R2", async () => {
		const owner = await makeUser();
		const viewer = await makeUser();
		const { gameId, posted } = await publicGame(owner, EMAILS);
		await download(`/v1/games/${gameId}/download`, viewer);

		const obj = await env.SHARE_BUCKET.get(`saves/${gameId}.zip`);
		expect(new Uint8Array(await obj!.arrayBuffer())).toEqual(posted);
	});

	it("serves the owner the stored bytes", async () => {
		const owner = await makeUser();
		const { gameId, posted } = await publicGame(owner, EMAILS);
		expect(await download(`/v1/games/${gameId}/download`, owner)).toEqual(
			posted,
		);
	});

	it("serves the admin download the stored bytes", async () => {
		const owner = await makeUser();
		const admin = await makeSiteAdmin();
		const { gameId, posted } = await publicGame(owner, EMAILS);
		expect(await download(`/v1/admin/games/${gameId}/download`, admin)).toEqual(
			posted,
		);
	});

	it("serves another user a save with no address as stored", async () => {
		const owner = await makeUser();
		const viewer = await makeUser();
		const { gameId, posted } = await publicGame(owner);
		expect(await download(`/v1/games/${gameId}/download`, viewer)).toEqual(
			posted,
		);
	});

	it("refuses another user a stored ZIP it cannot read, and records the refused download", async () => {
		const owner = await makeUser();
		const viewer = await makeUser();
		const { gameId } = await publicGame(owner, EMAILS);
		await env.SHARE_BUCKET.put(
			`saves/${gameId}.zip`,
			new TextEncoder().encode("not a zip archive"),
		);

		const res = await request.get({
			path: `/v1/games/${gameId}/download`,
			as: viewer,
		});
		await expectErrorCode(res, { status: 500, code: "SAVE_UNREADABLE" });
		// The audit INSERT is fire-and-forget; poll.
		await pollUntil(async () => (await downloadEvents(gameId)).length > 0);
		expect(await downloadEvents(gameId)).toEqual([
			{ size: 0, refused: "SAVE_UNREADABLE" },
		]);
	});
});
