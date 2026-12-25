import { describe, expect, it } from "vitest";
import { buildFeed, FEED_ROWS, feedRows } from "../../src/lib/home/feed";

const video = (id: string, published_at: string, from = "feed") => ({
	platform: "youtube",
	id,
	published_at,
	from,
});
const article = (
	article_id: string,
	first_published_at: string,
	featured = false,
) => ({ article_id, first_published_at, featured });

const EMPTY = {
	featuredVideos: [],
	creatorVideos: [],
	tournamentVideos: [],
	articles: [],
};

describe("buildFeed", () => {
	it("puts featured items first, newest first within each group", () => {
		const items = buildFeed({
			featuredVideos: [video("fv", "2026-01-01T00:00:00Z")],
			creatorVideos: [video("c", "2026-06-03T00:00:00Z")],
			tournamentVideos: [video("t", "2026-06-01T00:00:00Z")],
			articles: [
				article("fa", "2026-02-01T00:00:00Z", true),
				article("a", "2026-06-02T00:00:00Z"),
			],
		});
		expect(items.map((i) => i.key)).toEqual([
			"article:fa",
			"youtube:fv",
			"youtube:c",
			"article:a",
			"youtube:t",
		]);
	});

	it("orders by instant, not by how the timestamp is written", () => {
		const items = buildFeed({
			...EMPTY,
			// 23:00 UTC, an hour before the article.
			creatorVideos: [video("v", "2026-06-02T01:00:00+02:00")],
			articles: [article("a", "2026-06-02T00:00:00Z")],
		});
		expect(items.map((i) => i.type)).toEqual(["article", "video"]);
	});

	it("keeps one copy of a video: featured, then creator, then playlist", () => {
		const at = "2026-06-01T00:00:00Z";
		const items = buildFeed({
			...EMPTY,
			featuredVideos: [video("x", at, "featured")],
			creatorVideos: [video("x", at, "creator"), video("y", at, "creator")],
			tournamentVideos: [video("y", at, "playlist")],
		});
		expect(
			items.map((i) => (i.type === "video" ? [i.key, i.video.from] : [])),
		).toEqual([
			["youtube:x", "featured"],
			["youtube:y", "creator"],
		]);
	});
});

describe("feedRows", () => {
	const items = buildFeed({
		...EMPTY,
		creatorVideos: Array.from({ length: FEED_ROWS + 2 }, (_, i) =>
			video(`v${i}`, `2026-06-${String(i + 10)}T00:00:00Z`),
		),
		articles: [article("old", "2026-01-01T00:00:00Z")],
	});

	it("cuts every filter to the row count", () => {
		expect(feedRows(items, "all")).toHaveLength(FEED_ROWS);
		expect(feedRows(items, "video")).toHaveLength(FEED_ROWS);
	});

	it("filters before it cuts", () => {
		expect(feedRows(items, "all").some((i) => i.type === "article")).toBe(
			false,
		);
		expect(feedRows(items, "article").map((i) => i.key)).toEqual([
			"article:old",
		]);
	});
});
