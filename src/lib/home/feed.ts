// The home page's Videos and articles list: what is in it, its order, and what
// each filter shows. No `$lib` imports, so cloud's unit project can test it
// (cloud/src/home-feed.test.ts).
import { videoKey } from "../video-key";

// Rows shown under each filter. Every feed behind the list has a cap of its own
// in the Worker, and each has to be at least this many.
export const FEED_ROWS = 8;

interface VideoLike {
	platform: string;
	id: string;
	published_at: string;
}

interface ArticleLike {
	article_id: string;
	first_published_at: string;
	featured: boolean;
}

export type FeedItem<V, A> =
	| { type: "video"; key: string; publishedAt: string; video: V }
	| { type: "article"; key: string; publishedAt: string; article: A };

export type FeedFilter = "all" | "video" | "article";

// Featured items first, then the rest, newest first within each group.
//
// A video can be in more than one feed, and the first copy wins. Featured
// snapshots lead, because a featured video outlives the feed it came from.
// Creator videos come next, because they always carry the uploader's Per-Ankh
// account and a playlist entry may not.
export function buildFeed<V extends VideoLike, A extends ArticleLike>(feeds: {
	featuredVideos: readonly V[];
	creatorVideos: readonly V[];
	tournamentVideos: readonly V[];
	articles: readonly A[];
}): FeedItem<V, A>[] {
	const featuredKeys = new Set(feeds.featuredVideos.map(videoKey));
	const videos = new Map<string, V>();
	for (const video of [
		...feeds.featuredVideos,
		...feeds.creatorVideos,
		...feeds.tournamentVideos,
	]) {
		const key = videoKey(video);
		if (!videos.has(key)) videos.set(key, video);
	}
	const entries: { featured: boolean; item: FeedItem<V, A> }[] = [
		...[...videos].map(([key, video]) => ({
			featured: featuredKeys.has(key),
			item: {
				type: "video" as const,
				key,
				publishedAt: video.published_at,
				video,
			},
		})),
		...feeds.articles.map((article) => ({
			featured: article.featured,
			item: {
				type: "article" as const,
				key: `article:${article.article_id}`,
				publishedAt: article.first_published_at,
				article,
			},
		})),
	];
	return entries
		.sort(
			(a, b) =>
				Number(b.featured) - Number(a.featured) ||
				Date.parse(b.item.publishedAt) - Date.parse(a.item.publishedAt),
		)
		.map((e) => e.item);
}

// The rows a filter shows. It filters before it cuts, so a filter can fill the
// list with items the All list has no room for.
export function feedRows<V, A>(
	items: readonly FeedItem<V, A>[],
	filter: FeedFilter,
): FeedItem<V, A>[] {
	return items
		.filter((item) => filter === "all" || item.type === filter)
		.slice(0, FEED_ROWS);
}
