// Moderation after publication (issue #401): a viewer's report, the admin
// queue it lands in, and the decisions an admin can take on one article.
//
// The text gate on publish is the only screening before an article is public, and
// it has no review band: article text has no admin review step. This module is
// what follows publication. A report opens a queue row, and an admin resolves
// it or takes the article down.
//
// A takedown closes the row (migration 0059). Its images are deleted and
// purged, its star and open reports are cleared, and no reader returns it
// again, its author's own list included. It is not reversible.

import { PUBLISHED_WHERE, recordArticleEvent } from "./handlers";
import { deleteArticleImages } from "./storage";
import { isSiteAdmin, type AdminAuthEnv } from "../admin";
import { countEventsSince } from "../games";
import { displayNameSql } from "../identity";
import { ceilingFrom } from "../read-budget";
import {
	ModerateArticleSchema,
	ReportArticleSchema,
	type ArticleModerationAction,
} from "../schemas/article";
import type { ScreenshotStorageEnv } from "../screenshots/storage";
import { sessionFromRequest, type SessionEnv } from "../session";
import type { EventsEnv, QueryableD1 } from "../d1";
import {
	cloudCorsHeaders,
	errorResponse,
	isoInstantSql,
	jsonResponse,
	parseJsonBody,
} from "../util";

export interface ArticleModerationEnv
	extends SessionEnv, EventsEnv, AdminAuthEnv, ScreenshotStorageEnv {
	SHARE_DB: QueryableD1;
	ALLOWED_ORIGINS: string;
	PER_USER_ARTICLE_REPORTS_PER_HOUR?: string;
}

// Hourly ceiling on the reports one account files, charged on success, for
// the reasons PER_USER_SCREENSHOT_REPORTS_PER_HOUR gives
// (screenshots/moderation.ts): the composite PK already holds a reporter to
// one report per article, and the counter's rows are KEEP_FOREVER.
export const PER_USER_ARTICLE_REPORTS_PER_HOUR = 20;

// ---------- Report ----------

// POST /v1/articles/:id/report — a signed-in viewer reports a published article.
export async function handleArticleReport(
	articleId: string,
	request: Request,
	env: ArticleModerationEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const session = await sessionFromRequest(env, request);
	if (!session) return errorResponse("Unauthorized", 401, cors, "UNAUTHORIZED");
	const userId = session.data.user_id;

	const body = await parseJsonBody(request, ReportArticleSchema, cors);
	if (!body.ok) return body.response;

	const target = await env.SHARE_DB.prepare(
		`SELECT g.user_id FROM articles g WHERE g.article_id = ? AND ${PUBLISHED_WHERE}`,
	)
		.bind(articleId)
		.first<{ user_id: string }>();
	if (!target) {
		return errorResponse("That article is gone", 404, cors, "NOT_FOUND");
	}
	if (target.user_id === userId) {
		return errorResponse(
			"That's your own article. Edit or delete it instead.",
			409,
			cors,
			"OWN_ARTICLE",
		);
	}

	const filed = await countEventsSince(
		env.EVENTS_DB,
		"article_report",
		"user_id",
		userId,
	);
	if (
		filed >=
		ceilingFrom(
			env.PER_USER_ARTICLE_REPORTS_PER_HOUR,
			PER_USER_ARTICLE_REPORTS_PER_HOUR,
			"PER_USER_ARTICLE_REPORTS_PER_HOUR",
		)
	) {
		return errorResponse(
			"You've reported a lot of articles this hour. Try again later.",
			429,
			cors,
			"RATE_LIMIT_ARTICLE_REPORT",
		);
	}

	// One open report per reporter per article. A repeat while it is open
	// corrects the reason; a repeat after an admin resolved it does nothing,
	// the screenshot_reports upsert's rule.
	const write = await env.SHARE_DB.prepare(
		`INSERT INTO article_reports (article_id, reporter_user_id, reason)
		 VALUES (?, ?, ?)
		 ON CONFLICT(article_id, reporter_user_id) DO UPDATE SET
		   reason = excluded.reason,
		   created_at = datetime('now')
		 WHERE article_reports.resolved_at IS NULL`,
	)
		.bind(articleId, userId, body.body.reason)
		.run();
	if (write.meta.changes > 0) {
		await recordArticleEvent(env, "article_report", userId, request, {
			article_id: articleId,
			reason: body.body.reason,
		});
	}

	// The same answer whether the report was filed, corrected or dropped, so a
	// reporter cannot read an admin's decision off the response.
	return jsonResponse({ ok: true }, 200, cors);
}

// ---------- The admin queue ----------

interface ModerationRow {
	article_id: string;
	slug: string;
	published_title: string;
	published_at: string;
	first_published_at: string;
	featured_at: string | null;
	user_id: string;
	author_name: string | null;
	author_slug: string | null;
}

interface ReportRow {
	article_id: string;
	reason: string;
	created_at: string;
	reporter_user_id: string;
	reporter_name: string | null;
	reporter_slug: string | null;
}

const MODERATION_COLUMNS = `
	g.article_id, g.slug, g.published_title,
	${isoInstantSql("g.published_at")} AS published_at,
	${isoInstantSql("g.first_published_at")} AS first_published_at,
	g.featured_at, g.user_id,
	${displayNameSql("u")} AS author_name, u.slug AS author_slug`;

const MODERATION_FROM = `FROM articles g JOIN users u ON u.user_id = g.user_id`;

function serializeModerationRow(row: ModerationRow, reports: ReportRow[]) {
	return {
		article_id: row.article_id,
		slug: row.slug,
		title: row.published_title,
		published_at: row.published_at,
		first_published_at: row.first_published_at,
		featured: row.featured_at != null,
		author: {
			user_id: row.user_id,
			display_name: row.author_name,
			slug: row.author_slug,
		},
		reports: reports.map((r) => ({
			reason: r.reason,
			created_at: r.created_at,
			reporter: {
				user_id: r.reporter_user_id,
				display_name: r.reporter_name,
				slug: r.reporter_slug,
			},
		})),
	};
}

// GET /v1/admin/articles — the moderation tab's payload. Two lists, the
// screenshot queue's shape: published articles with an open report, oldest
// report first, and the featured articles, newest star first, so a star can be
// taken back.
export async function handleAdminListArticles(
	request: Request,
	env: ArticleModerationEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const session = await sessionFromRequest(env, request);
	if (!(await isSiteAdmin(env, session))) {
		return errorResponse("Not found", 404, cors, "NOT_FOUND");
	}

	const queued = await env.SHARE_DB.prepare(
		`SELECT ${MODERATION_COLUMNS} ${MODERATION_FROM}
		 WHERE ${PUBLISHED_WHERE}
		   AND EXISTS (SELECT 1 FROM article_reports r
		               WHERE r.article_id = g.article_id AND r.resolved_at IS NULL)
		 ORDER BY (SELECT MIN(r.created_at) FROM article_reports r
		           WHERE r.article_id = g.article_id AND r.resolved_at IS NULL) ASC`,
	).all<ModerationRow>();

	const featured = await env.SHARE_DB.prepare(
		`SELECT ${MODERATION_COLUMNS} ${MODERATION_FROM}
		 WHERE g.featured_at IS NOT NULL AND ${PUBLISHED_WHERE}
		 ORDER BY g.featured_at DESC, g.rowid DESC`,
	).all<ModerationRow>();

	const reports = await env.SHARE_DB.prepare(
		`SELECT r.article_id, r.reason,
		        ${isoInstantSql("r.created_at")} AS created_at, r.reporter_user_id,
		        ${displayNameSql("u")} AS reporter_name, u.slug AS reporter_slug
		 FROM article_reports r
		 JOIN users u ON u.user_id = r.reporter_user_id
		 WHERE r.resolved_at IS NULL
		 ORDER BY r.created_at ASC`,
	).all<ReportRow>();

	const byArticle = new Map<string, ReportRow[]>();
	for (const report of reports.results ?? []) {
		const list = byArticle.get(report.article_id);
		if (list) list.push(report);
		else byArticle.set(report.article_id, [report]);
	}
	const serialize = (row: ModerationRow) =>
		serializeModerationRow(row, byArticle.get(row.article_id) ?? []);

	return jsonResponse(
		{
			queue: (queued.results ?? []).map(serialize),
			featured: (featured.results ?? []).map(serialize),
		},
		200,
		cors,
	);
}

// ---------- The admin decision ----------

async function resolveOpenReports(
	env: ArticleModerationEnv,
	articleId: string,
	adminUserId: string,
): Promise<void> {
	await env.SHARE_DB.prepare(
		`UPDATE article_reports
		    SET resolved_at = datetime('now'), resolved_by = ?
		  WHERE article_id = ? AND resolved_at IS NULL`,
	)
		.bind(adminUserId, articleId)
		.run();
}

// POST /v1/admin/articles/:id/moderate — one decision, named in the body.
export async function handleArticleModerate(
	articleId: string,
	request: Request,
	env: ArticleModerationEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const session = await sessionFromRequest(env, request);
	if (!session || !(await isSiteAdmin(env, session))) {
		return errorResponse("Not found", 404, cors, "NOT_FOUND");
	}
	const adminUserId = session.data.user_id;

	const body = await parseJsonBody(request, ModerateArticleSchema, cors);
	if (!body.ok) return body.response;
	const action: ArticleModerationAction = body.body.action;

	const row = await env.SHARE_DB.prepare(
		`SELECT published_doc IS NOT NULL AS published, taken_down_at
		 FROM articles WHERE article_id = ?`,
	)
		.bind(articleId)
		.first<{ published: number; taken_down_at: string | null }>();
	if (!row) {
		return errorResponse("That article is gone", 404, cors, "NOT_FOUND");
	}

	switch (action) {
		case "takedown": {
			// COALESCE keeps the first admin's decision on a repeat. The image
			// rows and objects go: a takedown is the decision that removes the
			// article's content, and a closed row has no reader to serve them.
			// Re-run on a repeated takedown, because the purge logs rather than
			// throws, so taking the article down again is the only recovery a
			// half-failed purge has.
			await env.SHARE_DB.prepare(
				`UPDATE articles
				    SET taken_down_at = COALESCE(taken_down_at, datetime('now')),
				        taken_down_by = COALESCE(taken_down_by, ?),
				        featured_at = NULL,
				        featured_by = NULL
				  WHERE article_id = ?`,
			)
				.bind(adminUserId, articleId)
				.run();
			await env.SHARE_DB.prepare(
				"DELETE FROM article_images WHERE article_id = ?",
			)
				.bind(articleId)
				.run();
			await deleteArticleImages(env, articleId);
			await resolveOpenReports(env, articleId, adminUserId);
			break;
		}
		case "star": {
			if (row.published !== 1 || row.taken_down_at != null) {
				return errorResponse(
					"Only a published article can be starred",
					409,
					cors,
					"ARTICLE_NOT_PUBLISHED",
				);
			}
			// COALESCE keeps the timestamp the home panel orders by, so pressing
			// it twice does not move an article to the front. The WHERE holds the
			// check above at write time against a concurrent takedown.
			await env.SHARE_DB.prepare(
				`UPDATE articles
				    SET featured_at = COALESCE(featured_at, datetime('now')),
				        featured_by = COALESCE(featured_by, ?)
				  WHERE article_id = ? AND published_doc IS NOT NULL
				    AND taken_down_at IS NULL`,
			)
				.bind(adminUserId, articleId)
				.run();
			break;
		}
		case "unstar": {
			await env.SHARE_DB.prepare(
				"UPDATE articles SET featured_at = NULL, featured_by = NULL WHERE article_id = ?",
			)
				.bind(articleId)
				.run();
			break;
		}
		case "resolve_reports": {
			await resolveOpenReports(env, articleId, adminUserId);
			break;
		}
	}

	await recordArticleEvent(env, "article_moderate", adminUserId, request, {
		article_id: articleId,
		action,
	});
	return jsonResponse({ ok: true }, 200, cors);
}
