// Migration 0070 over rows written under the old names: the tables keep their
// rows and foreign keys, and `ai_usage` and `events` carry the new values.

import { applyD1Migrations, env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { KEEP_FOREVER, RETENTION_BUCKETS } from "../../../src/retention";

const RENAME = "0070_articles.sql";
const GUIDE = "g".repeat(21);
const AUTHOR = "u".repeat(21);

const OLD_EVENT_TYPES = [
	"guide_image_upload_attempt",
	"guide_export",
	"guide_publish",
	"guide_delete",
	"guide_report",
	"guide_moderate",
];

beforeAll(async () => {
	const at = env.TEST_MIGRATIONS.findIndex((m) => m.name === RENAME);
	expect(at).toBeGreaterThan(0);
	await applyD1Migrations(env.SHARE_DB, env.TEST_MIGRATIONS.slice(0, at));

	const db = env.SHARE_DB;
	await db.batch([
		db
			.prepare(
				"INSERT INTO users (user_id, discord_id, discord_username, display_name) VALUES (?, '1', 'a', 'A')",
			)
			.bind(AUTHOR),
		db
			.prepare(
				"INSERT INTO guides (guide_id, user_id, slug, working_title, working_doc) VALUES (?, ?, 'rome', 'Rome', '{}')",
			)
			.bind(GUIDE, AUTHOR),
		db
			.prepare(
				"INSERT INTO guide_images (image_id, guide_id, user_id, r2_key, width, height, size_bytes) VALUES ('i', ?, ?, 'guides/g/i.webp', 1, 1, 1)",
			)
			.bind(GUIDE, AUTHOR),
		db
			.prepare(
				"INSERT INTO guide_reports (guide_id, reporter_user_id, reason) VALUES (?, ?, 'other')",
			)
			.bind(GUIDE, AUTHOR),
		db
			.prepare(
				"INSERT INTO guide_publishes (guide_id, user_id, first) VALUES (?, ?, 1)",
			)
			.bind(GUIDE, AUTHOR),
		...["guide_image", "guide_text", "screenshot"].map((feature) =>
			db
				.prepare(
					"INSERT INTO ai_usage (feature, user_id, input_tokens, cached_input_tokens, output_tokens) VALUES (?, ?, 1, 0, 0)",
				)
				.bind(feature, AUTHOR),
		),
		...OLD_EVENT_TYPES.map((type) =>
			db
				.prepare(
					"INSERT INTO events (event_type, user_id, metadata) VALUES (?, ?, ?)",
				)
				.bind(
					type,
					AUTHOR,
					type === "guide_moderate"
						? JSON.stringify({ guide_id: GUIDE, action: "star" })
						: null,
				),
		),
		db.prepare("INSERT INTO events (event_type) VALUES ('upload')"),
	]);

	await applyD1Migrations(env.SHARE_DB, env.TEST_MIGRATIONS);
});

async function column(sql: string): Promise<unknown[]> {
	const rows = await env.SHARE_DB.prepare(sql).raw();
	return rows.map((row) => row[0]);
}

describe("migration 0070", () => {
	it("keeps the rows, and the cascade from an article to its children", async () => {
		for (const table of [
			"articles",
			"article_images",
			"article_reports",
			"article_publishes",
		]) {
			expect(await column(`SELECT article_id FROM ${table}`), table).toEqual([
				GUIDE,
			]);
		}
		await env.SHARE_DB.prepare("DELETE FROM articles").run();
		expect(await column("SELECT article_id FROM article_images")).toEqual([]);
		expect(await column("SELECT article_id FROM article_reports")).toEqual([]);
	});

	it("leaves no schema object under the old name", async () => {
		expect(
			await column(
				"SELECT name FROM sqlite_master WHERE name LIKE '%guide%' OR sql LIKE '%guide%'",
			),
		).toEqual([]);
	});

	it("renames the usage features and leaves the others", async () => {
		expect(await column("SELECT feature FROM ai_usage ORDER BY id")).toEqual([
			"article_image",
			"article_text",
			"screenshot",
		]);
	});

	it("renames the event types to ones the retention policy lists", async () => {
		const types = await column("SELECT event_type FROM events ORDER BY id");
		expect(types).toEqual([
			"article_image_upload_attempt",
			"article_export",
			"article_publish",
			"article_delete",
			"article_report",
			"article_moderate",
			"upload",
		]);
		const listed = [
			...RETENTION_BUCKETS.flatMap((b) => b.types),
			...KEEP_FOREVER,
		];
		expect(listed).toEqual(expect.arrayContaining(types));
	});

	it("renames the id in an event's metadata and keeps the rest", async () => {
		const [metadata] = await column(
			"SELECT metadata FROM events WHERE event_type = 'article_moderate'",
		);
		expect(JSON.parse(metadata as string)).toEqual({
			article_id: GUIDE,
			action: "star",
		});
	});
});
