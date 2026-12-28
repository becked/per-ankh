// Nightly retention sweep over the `events` table, run from the Worker's
// `scheduled` handler (see index.ts; cron config in wrangler.toml).
//
// Policy is declarative: add an event type to a bucket (or KEEP_FOREVER)
// and the sweep picks it up. Types in no list are NEVER deleted — they're
// counted and logged so a new event type surfaces for an explicit policy
// decision instead of silently inheriting a default. The deletion scope
// is expected to grow over time (e.g. a future security_events table).

// The cron pattern this sweep runs on. Named here so index.ts can dispatch on
// it by exact match rather than by falling through: staging declares the stats
// precompute's patterns and not this one, and a fall-through would sweep its
// events the first time a stats pattern drifted out of sync. Kept in step by
// eye with `crons` in wrangler.toml — nothing imports a wrangler config.
export const RETENTION_CRON = "47 3 * * *";

interface RetentionBucket {
	readonly name: string;
	// SQLite datetime() modifier, e.g. "-90 days".
	readonly olderThan: string;
	readonly types: readonly string[];
}

export const RETENTION_BUCKETS: readonly RetentionBucket[] = [
	{
		// Pure rate-limit counters. Every rate-limit read spans 1 hour
		// (countEventsSince in games.ts, enforceTournamentViewRateLimit);
		// 24h keeps a debugging margin. Nothing aggregates these for
		// display — verified before choosing the window.
		name: "rate_limit_counters",
		olderThan: "-24 hours",
		types: [
			"anon_read",
			"tournament_view",
			// Tournament list reads (tournament/public.ts): its own budget rather
			// than tournament_view's, so the /tournaments index can't drain the
			// tournament pages' allowance. Same 1h counter role,
			// metadata-free.
			"tournament_list_view",
			// Game→tournament link reads (tournament/public.ts): its own budget
			// rather than tournament_view's, so /games/* crawls can't drain the
			// tournament pages' allowance. Same 1h counter role, metadata-free.
			"tournament_link_view",
			// Public /stats bundle reads (stats/handlers.ts): its own budget
			// rather than anon_read's, so a crawl of /games/* can't decide when
			// the global stats page starts refusing — and vice versa. Same 1h
			// counter role, metadata-free.
			"global_stats_view",
			// Ad-hoc query reads (query/handlers.ts): its own budget again, and
			// specifically not a share of global_stats_view's — this is the one
			// endpoint whose cost per request the caller picks, so its ceiling
			// has to move without moving the stats bundles'. Same 1h counter
			// role, metadata-free: what the question *was* is on the access-log
			// line as a shape (source, measure, grouping and filter keys), never
			// as values, and never here.
			"ad_hoc_query_view",
			// Season leaderboard reads (stats/handlers.ts): its own budget for the
			// same reason, and not a share of global_stats_view's either — /players
			// is anonymous where /stats is session-gated, so pooling them would
			// let a crawl of the public board decide when signed-in visitors stop
			// getting charts. Same 1h counter role, metadata-free.
			"season_view",
			// Home-page stats-summary reads (stats/handlers.ts): its own budget
			// again, and not a share of anon_read's even though the same page load
			// spends both — anon_read is home's tightest ceiling already, so
			// pooling would halve the page's headroom against itself. Same 1h
			// counter role, metadata-free.
			"home_summary_view",
			"user_search",
			// Header people search (users.ts): same counter role as
			// user_search, its own budget. Metadata is q_length only.
			"user_search_public",
			// Signed-in reads of the games list across users (games-browse.ts),
			// the header's games search among them: a per-account budget beside
			// the people search's. Metadata-free.
			"game_list_view",
			// Profile-URL writes (users.ts): one row per request to either the
			// setter or the release, not per success, because it's the rejected
			// ones that need bounding. Metadata-free — which name was tried isn't
			// worth keeping; the changes that landed are recorded by slug_claim /
			// slug_release in the bucket below.
			"slug_claim_attempt",
			// Caster self-service ledger (player.ts): inserted per cast/uncast,
			// read only by the 1h schedule budget. Metadata-free by design.
			"tournament_schedule",
			// Prediction write ledger (predictions.ts): inserted per pick write,
			// read only by the 1h prediction budget. Metadata-free.
			"tournament_prediction",
			// Challenge page reads (challenges/handlers.ts): list and detail.
			// Same 1h counter role, metadata-free.
			"challenge_view",
			// Game→challenge link reads (challenges/handlers.ts): its own
			// budget for the tournament_link_view reason — every /games/[id]
			// render calls it, so on the page budget a game crawl would take
			// /challenges down with it. Same 1h counter role, metadata-free.
			"challenge_link_view",
			// Screenshot upload attempts (screenshots/handlers.ts): inserted per
			// request that passes the terms, ownership, visibility and cap
			// checks, not per stored screenshot,
			// for the slug_claim_attempt reason — it's the refused uploads that
			// need bounding, since a refusal spends a Clef call and no quota.
			// The screenshots that landed are recorded by screenshot_upload in
			// the bucket below. Metadata-free.
			"screenshot_upload_attempt",
			// Article image upload attempts (articles/handlers.ts), the screenshot
			// attempt counter's twin: one per request that passes the terms,
			// ownership and cap checks. Metadata-free.
			"article_image_upload_attempt",
			// Article exports (articles/handlers.ts): one per ZIP an author
			// downloads, read only by the hourly export ceiling. The author
			// copying their own article is not an audit record, unlike
			// tournament_export, which is an organizer's. Metadata-free.
			"article_export",
			// Screenshot gallery reads (screenshots/handlers.ts): the game
			// strip and the profile tab, on one budget rather than two — they
			// have the same one-read-per-gallery-view shape, so there is
			// nothing a second budget would protect. Its own budget rather
			// than anon_read's for the challenge_link_view reason: the strip
			// read runs on every /games/[id] render. Metadata-free.
			"screenshot_view",
			// Link-preview card reads (og-card/handler.ts). Its own budget
			// rather than anon_read's because the populations differ — this
			// meters whatever fetched a pasted link, anon_read meters people
			// reading the page. Metadata-free.
			"og_card_view",
			// Momentum summary status reads (momentum-summary/handler.ts): game
			// detail's momentum chart (GameMomentum.svelte) polls while an attempt
			// may be running. Its own budget because the route is signed-in only
			// and polls, where anon_read meters non-owner game reads.
			// Metadata-free.
			"momentum_summary_view",
			// Map picture reads (map-picture/handler.ts). Its own budget for the
			// og_card_view reason: the picture is an image a page embeds, not
			// the page. Metadata-free.
			"map_picture_view",
			// The Discord bot's /per-ankh ask commands and Show clicks
			// (discord/interactions.ts): one for each from an account, read only by
			// the per-account hourly limit.
			// Metadata-free.
			"discord_ask",
		],
	},
	{
		// General audit trail. Must stay >= 30 days: `./per-ankh admin
		// stats` computes 30-day activity from upload/login/delete.
		// login_denied is historical — no longer written, but old rows
		// exist in prod and age out through this bucket.
		name: "general_audit",
		olderThan: "-90 days",
		types: [
			"upload",
			"reimport",
			"admin_reimport",
			"admin_reindex",
			// Site-admin rebuild of the rating cache and every player's
			// suggested-opponent list (cloud/src/ratings/handlers.ts). Rare and
			// site-wide, so worth the same 90 days as the other admin sweeps.
			"ratings_rebuild",
			"delete",
			"download",
			"visibility_change",
			"collection_change",
			"name_change",
			// Owner corrections of which player they were on a save
			// (handleGamePatch). Carries { uploader_player_index,
			// user_nation }, which is the only record that the nation and win
			// now on the games row aren't the ones the upload picked.
			"uploader_change",
			// Profile-URL changes (users.ts): slug_claim when a name is taken or
			// renamed onto, slug_release when it's given up. Not once per account
			// — users rename, bounded to one change a week by the cooldown — and
			// between them they are the only record of who held a name, since the
			// users row shows the current value only and a released name is
			// immediately claimable by someone else. slug_claim carries
			// { slug, previous_slug }, slug_release { previous_slug }, so either
			// row names both sides of the transition.
			//
			// Derived slugs (first login, `admin backfill-slugs`) write neither:
			// they're issued, not chosen, and reproducible from the display name
			// they came from.
			"slug_claim",
			"slug_release",
			"login",
			"logout",
			"login_denied",
			"online_id_remove",
			"purge_games",
			// A stored screenshot (screenshots/handlers.ts), carrying the
			// classifier's verdict as it stood. 90 days is the same window the
			// other content writes get: the row in game_screenshots is the
			// durable record, and this is the upload's audit trail beside it.
			"screenshot_upload",
			// An owner removing their own screenshot
			// (screenshots/handlers.ts). The same window and the same role as
			// `delete` for a game: the row is gone, so this is the only record
			// that it existed. A report and a moderation decision are a
			// different weight and are KEEP_FOREVER below.
			"screenshot_delete",
			// An article published (articles/handlers.ts), first publish or a
			// publish of changes. The articles row is the durable record; the
			// publish caps read article_publishes, not these.
			"article_publish",
			// An author deleting their own article, the screenshot_delete role.
			"article_delete",
		],
	},
];

// Never deleted; listed so the unknown-type detector skips them.
// Tournament rows are an accountability record (retro-edits, slot
// substitutions) and trivially small. delete_game / nuke_user are written
// by the admin CLI (scripts/admin), not the Worker — destructive-admin
// audit.
export const KEEP_FOREVER: readonly string[] = [
	"tournament_admin",
	"tournament_create",
	// Challenge lifecycle (challenges/handlers.ts): create/patch/delete each
	// write one row — the rules a leaderboard was scored against, and who
	// changed them, are an accountability record like tournament_admin.
	"challenge_create",
	"challenge_admin",
	"tournament_system",
	"tournament_slot_substituted",
	"tournament_self_signup",
	"tournament_self_withdraw",
	"tournament_export",
	"delete_game",
	"nuke_user",
	// Seat attribution, both written by the admin CLI (scripts/admin): an
	// operator dropping a user_online_ids link, and an operator changing which
	// seat a game's owner claimed. Here rather than in general_audit for the
	// reason delete_game is: the user-facing halves (`online_id_remove`,
	// `uploader_change`) are a different actor and age out with that bucket,
	// and these two are the only record that an operator moved a seat's credit
	// — neither user_online_ids nor player_summaries.is_uploader keeps a
	// history of its own.
	"unlink_online_id",
	"set_uploader",
	// An operator ending a user's sessions, written by the admin CLI. The
	// user's own `logout` is a different actor and ages out with general_audit.
	"sign_out_user",
	// Screenshot moderation (screenshots/moderation.ts). A report is one
	// person saying a published image is wrong and a `screenshot_moderate` row
	// is an admin deciding what to do about it — the two halves of an
	// accountability record, and the only durable one for either: a resolved
	// report keeps no reason history, and a hidden row says who hid it but not
	// what was reported or when it was read.
	//
	// `screenshot_report` is also the counter behind the per-account report
	// ceiling, which is why the report endpoint charges it on success only —
	// a row per refused attempt would accumulate in a list nothing prunes.
	"screenshot_report",
	"screenshot_moderate",
	// Article moderation (articles/moderation.ts), the two halves of the same
	// accountability record. `article_report` is also the counter behind the
	// per-account report ceiling, charged on success only.
	"article_report",
	"article_moderate",
];

export interface RetentionSweepResult {
	// bucket name -> rows deleted
	deleted: Record<string, number>;
	// event_type -> surviving row count, for types in no policy list
	unknownTypes: Record<string, number>;
}

export async function sweepEvents(
	db: D1Database,
): Promise<RetentionSweepResult> {
	const deleted: Record<string, number> = {};

	for (const bucket of RETENTION_BUCKETS) {
		const placeholders = bucket.types.map(() => "?").join(", ");
		const result = await db
			.prepare(
				`DELETE FROM events
				 WHERE event_type IN (${placeholders})
				   AND created_at < datetime('now', ?)`,
			)
			.bind(...bucket.types, bucket.olderThan)
			.run();
		deleted[bucket.name] = result.meta.changes;
	}

	const allKnownTypes = [
		...RETENTION_BUCKETS.flatMap((b) => b.types),
		...KEEP_FOREVER,
	];
	const placeholders = allKnownTypes.map(() => "?").join(", ");
	const unknown = await db
		.prepare(
			`SELECT event_type, COUNT(*) AS count FROM events
			 WHERE event_type NOT IN (${placeholders})
			 GROUP BY event_type`,
		)
		.bind(...allKnownTypes)
		.all<{ event_type: string; count: number }>();

	const unknownTypes: Record<string, number> = {};
	for (const row of unknown.results) {
		unknownTypes[row.event_type] = row.count;
	}

	return { deleted, unknownTypes };
}

// Skiff drains the `security_events` table (a separate D1, SECURITY_DB)
// continuously over the D1 REST API. This nightly sweep is only a safety floor
// so the table can't grow unbounded if that drain stalls — Skiff's credential
// is read-only by design, so deletion is ours. Unlike `events`, every row ages
// out uniformly (no per-type buckets). See cloud/src/security-events.ts. A
// reader's window must fit inside this, such as the admin Health tab's 7 days
// (admin-health.ts); retention.test.ts holds the floor.
export const SECURITY_EVENTS_RETENTION = "-30 days";

export async function sweepSecurityEvents(db: D1Database): Promise<number> {
	const result = await db
		.prepare("DELETE FROM security_events WHERE ts < datetime('now', ?)")
		.bind(SECURITY_EVENTS_RETENTION)
		.run();
	return result.meta.changes;
}

// The `ai_usage` table (cloud/src/ai-usage.ts): one row per Explore ask
// question or classifier call. A question asked on the site carries the asker's
// IP. The table's longest reader is the monthly AI budget, which sums the
// current calendar month, at most 31 days back. 35 keeps a few days of margin
// and no more, because of the IP addresses.
export const AI_USAGE_RETENTION = "-35 days";

export async function sweepAiUsage(db: D1Database): Promise<number> {
	const result = await db
		.prepare("DELETE FROM ai_usage WHERE created_at < datetime('now', ?)")
		.bind(AI_USAGE_RETENTION)
		.run();
	return result.meta.changes;
}

// The `article_publishes` table (migrations 0059 and 0070): one row per publish
// attempt that passes the caps. Its longest reader is the 30-day new-article cap
// (articles/handlers.ts). 35 days keeps a few days of margin.
export const ARTICLE_PUBLISHES_RETENTION = "-35 days";

export async function sweepArticlePublishes(db: D1Database): Promise<number> {
	const result = await db
		.prepare(
			"DELETE FROM article_publishes WHERE created_at < datetime('now', ?)",
		)
		.bind(ARTICLE_PUBLISHES_RETENTION)
		.run();
	return result.meta.changes;
}
