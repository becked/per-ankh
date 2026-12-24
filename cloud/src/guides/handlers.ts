// User guides (issue #401): the author's draft, autosave, publish, delete,
// image upload and export (issue #447), and the three public reads.
//
// A guide has two document slots (migration 0059). Autosave writes the working
// copy and is never classified. Publish runs the text gate (clef.ts) over the
// working copy and, if it passes, copies that text to the published slot. A
// refused publish leaves the published slot as it was, so a live guide stays
// live while its author fixes the refused text.
//
// The text gate FAILS CLOSED, for the screenshot gate's reason: Clef returns a
// probability for anything, so a gate that opened on an error would be a gate
// only while the model was up.

import { strToU8, Zip, ZipDeflate, ZipPassThrough } from "fflate";
import { customAlphabet, nanoid } from "nanoid";
import * as v from "valibot";

import {
	buildGuideClefRequest,
	CLEF_MODEL,
	readGuideAnswers,
	REFUSAL_MESSAGES,
	TEXT_QUESTION_IDS,
	textGateTripped,
	type TextQuestionId,
} from "./clef";
import {
	deleteGuideImageObject,
	deleteGuideImages,
	guideImageAddress,
	guideImageSrcPrefix,
} from "./storage";
import {
	classifierBudgetResponse,
	inputOnlyUsage,
	runMetered,
	type AiLedgerEnv,
	type MeteredResult,
} from "../ai-usage";
import { buildAvatarUrl } from "../auth";
import { countEventsSince, zipResponse } from "../games";
import { displayNameSql } from "../identity";
import { beginR2Op, logError, logWarn, setLogField } from "../log";
import { ceilingFrom } from "../read-budget";
import {
	CreateGuideSchema,
	exceedsGuideDepth,
	guideDocSchema,
	guideImageSrcPattern,
	PublishGuideSchema,
	SaveGuideSchema,
} from "../schemas/guide";
import { clefReservedInputTokens } from "../screenshots/clef";
import { screenImagePart } from "../screenshots/handlers";
import type { ScreenshotStorageEnv } from "../screenshots/storage";
import { sessionFromRequest, type SessionEnv } from "../session";
import { termsGate } from "../terms";
import type { EventsEnv, QueryableD1 } from "../d1";
import {
	cloudCorsHeaders,
	errorResponse,
	getClientIp,
	isoInstantSql,
	isUniqueViolation,
	jsonResponse,
	parseJsonBody,
} from "../util";
import {
	EMPTY_GUIDE_DOC,
	GUIDE_DRAFTS_MAX,
	GUIDE_IMAGES_MAX,
	GUIDE_TEXT_MAX,
	GUIDE_TOO_LONG_MESSAGE,
	guideImageSources,
	guideTextLength,
	type GuideDoc,
} from "../../../src/lib/guides/content";
import { flattenGuide, guideExcerpt } from "../../../src/lib/guides/flatten";
import { guideMarkdown } from "../../../src/lib/guides/markdown";
import { guideImageKey } from "../../../src/lib/guides/public-urls";
import { slugify } from "../../../src/lib/utils/slug";

// AiLedgerEnv carries the Workers AI binding: the text gate on publish, and
// the screenshot gate on an image upload.
export interface GuidesEnv
	extends SessionEnv, AiLedgerEnv, ScreenshotStorageEnv {
	SHARE_DB: QueryableD1;
	ALLOWED_ORIGINS: string;
	NEW_GUIDES_PER_DAY?: string;
	NEW_GUIDES_PER_30_DAYS?: string;
	GUIDE_UPDATES_PER_DAY?: string;
	GUIDE_PUBLISH_ATTEMPTS_PER_HOUR?: string;
	PER_USER_GUIDE_IMAGES_PER_HOUR?: string;
	GUIDE_EXPORTS_PER_HOUR?: string;
}

// ---------- Caps ----------
//
// Starting values from the issue, expected to change, so each one is a
// wrangler var with this default (cloud/wrangler.toml). The storage caps
// (drafts, text, images, title) are code constants in
// src/lib/guides/content.ts, because the editor enforces them too.

// First publishes, per account.
const NEW_GUIDES_PER_DAY = 1;
const NEW_GUIDES_PER_30_DAYS = 5;
// Publishes of changes to an already-published guide, per account.
const GUIDE_UPDATES_PER_DAY = 10;
// Publish attempts that pass the caps, per account, including the ones the AI
// budget, a classifier error or the gate then refuses. The two caps above count
// publishes that landed; this is what bounds one author's classifier spend on
// retrying refused text. The total across authors is bounded by the AI
// ledger's budgets (cloud/src/ai-usage.ts).
const GUIDE_PUBLISH_ATTEMPTS_PER_HOUR = 20;
// Image upload attempts that pass the terms, ownership and cap checks, per
// account. Its own counter rather
// than the screenshot upload's, because one guide can hold 20 images and a
// shared budget would let a guide lock its author out of game screenshots.
const PER_USER_GUIDE_IMAGES_PER_HOUR = 40;
// Exports, per account. Each one reads every image the guide references out of
// R2, up to 20 of them.
const GUIDE_EXPORTS_PER_HOUR = 30;

function cap(env: GuidesEnv, name: keyof GuidesEnv, fallback: number): number {
	return ceilingFrom(env[name] as string | undefined, fallback, name);
}

// The largest request body an autosave accepts. A 30,000-character guide with
// heavy formatting is well under 1 MiB of JSON; the cap stops a body built to
// make the JSON parse itself the cost.
const SAVE_BODY_MAX_BYTES = 1024 * 1024;

// How many guides the home panel carries. Featured ones fill it first.
const HOME_GUIDES = 6;

// The excerpt a guide card shows under its title, on the home panel and a
// profile's Guides tab.
const EXCERPT_CHARS = 180;

// The excerpt a link-preview card draws. More than its lines hold, so the card
// decides where it ends (og-card/guide-card-svg.ts).
const CARD_IMAGE_EXCERPT_CHARS = 400;

// The guide card's excerpt, from a stored document.
function cardExcerpt(doc: string): string {
	return guideExcerpt(JSON.parse(doc) as GuideDoc, EXCERPT_CHARS);
}

// ---------- Rows ----------

// Every column the author's own reads need, from one place. The list of the
// author's guides reads the summary columns; the reads of one guide add the
// working document.
const OWNER_SUMMARY_COLUMNS = `
	g.guide_id, g.slug, g.working_title, g.working_rev,
	${isoInstantSql("g.working_updated_at")} AS working_updated_at,
	g.published_title, g.published_rev,
	${isoInstantSql("g.published_at")} AS published_at,
	${isoInstantSql("g.first_published_at")} AS first_published_at`;
const OWNER_COLUMNS = `${OWNER_SUMMARY_COLUMNS}, g.working_doc`;

interface OwnerSummaryRow {
	guide_id: string;
	slug: string | null;
	working_title: string;
	working_rev: number;
	working_updated_at: string;
	published_title: string | null;
	published_rev: number | null;
	published_at: string | null;
	first_published_at: string | null;
}

interface OwnerGuideRow extends OwnerSummaryRow {
	working_doc: string;
}

function ownerSummary(row: OwnerSummaryRow) {
	return {
		guide_id: row.guide_id,
		slug: row.slug,
		title: row.working_title,
		rev: row.working_rev,
		updated_at: row.working_updated_at,
		published:
			row.published_at == null
				? null
				: {
						title: row.published_title,
						published_at: row.published_at,
						first_published_at: row.first_published_at,
					},
		// True for a draft, and for a published guide whose working copy has
		// been saved since the copy that was published.
		has_unpublished_changes:
			row.published_rev == null || row.working_rev > row.published_rev,
	};
}

function serializeOwnerGuide(row: OwnerGuideRow) {
	return {
		...ownerSummary(row),
		doc: JSON.parse(row.working_doc) as GuideDoc,
	};
}

// The author's own guide, or null for "no such guide", "not yours" and "taken
// down" alike. A taken-down guide is not returned to its author.
async function loadOwnGuide(
	env: GuidesEnv,
	guideId: string,
	userId: string,
): Promise<OwnerGuideRow | null> {
	return env.SHARE_DB.prepare(
		`SELECT ${OWNER_COLUMNS} FROM guides g
		 WHERE g.guide_id = ? AND g.user_id = ? AND g.taken_down_at IS NULL`,
	)
		.bind(guideId, userId)
		.first<OwnerGuideRow>();
}

function notFound(cors: Record<string, string>): Response {
	return errorResponse(
		"That guide is gone, or it isn't yours",
		404,
		cors,
		"NOT_FOUND",
	);
}

// The refusal at the per-guide image cap. The upload's pre-check and the
// INSERT's own guard both answer it, so the author reads one message.
function imageLimit(cors: Record<string, string>): Response {
	return errorResponse(
		`A guide holds ${GUIDE_IMAGES_MAX} images. An image removed from it frees its slot within two days.`,
		409,
		cors,
		"GUIDE_IMAGE_LIMIT",
	);
}

// ---------- Create ----------

// POST /v1/guides — a new draft with an empty working copy.
//
// The drafts cap is in the INSERT, the screenshot caps' shape: a separate
// COUNT(*) guard would let two concurrent creates past it.
export async function handleCreateGuide(
	request: Request,
	env: GuidesEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const session = await sessionFromRequest(env, request);
	if (!session) return errorResponse("Unauthorized", 401, cors, "UNAUTHORIZED");
	const userId = session.data.user_id;

	const body = await parseJsonBody(request, CreateGuideSchema, cors);
	if (!body.ok) return body.response;

	const guideId = nanoid(21);
	const inserted = await env.SHARE_DB.prepare(
		`INSERT INTO guides (guide_id, user_id, working_title, working_doc)
		 SELECT ?, ?, ?, ?
		 WHERE (SELECT COUNT(*) FROM guides
		         WHERE user_id = ? AND first_published_at IS NULL
		           AND taken_down_at IS NULL) < ?
		 RETURNING guide_id`,
	)
		.bind(
			guideId,
			userId,
			body.body.title,
			JSON.stringify(EMPTY_GUIDE_DOC),
			userId,
			GUIDE_DRAFTS_MAX,
		)
		.first<{ guide_id: string }>();
	if (!inserted) {
		return errorResponse(
			`You have ${GUIDE_DRAFTS_MAX} unpublished drafts. Publish or delete one first.`,
			409,
			cors,
			"GUIDE_DRAFT_LIMIT",
		);
	}

	const row = await loadOwnGuide(env, guideId, userId);
	if (!row) return notFound(cors);
	return jsonResponse({ guide: serializeOwnerGuide(row) }, 201, cors);
}

// ---------- The author's reads ----------

// GET /v1/guides/:id — the editor's load: the working copy, and whether and
// when the guide is published.
export async function handleGetOwnGuide(
	guideId: string,
	request: Request,
	env: GuidesEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const session = await sessionFromRequest(env, request);
	if (!session) return errorResponse("Unauthorized", 401, cors, "UNAUTHORIZED");

	const row = await loadOwnGuide(env, guideId, session.data.user_id);
	if (!row) return notFound(cors);
	return jsonResponse({ guide: serializeOwnerGuide(row) }, 200, cors);
}

// GET /v1/users/me/guides — every guide of the signed-in author, drafts and
// published, most recently edited first. No LIMIT: the drafts cap and the
// publish caps bound it.
//
// Each row carries the excerpt its card on the author's Guides tab shows. A
// published guide's is the published copy's, the excerpt a visitor's card
// shows. A draft has only its working copy.
export async function handleMyGuides(
	request: Request,
	env: GuidesEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const session = await sessionFromRequest(env, request);
	if (!session) return errorResponse("Unauthorized", 401, cors, "UNAUTHORIZED");

	const rows = await env.SHARE_DB.prepare(
		`SELECT ${OWNER_SUMMARY_COLUMNS},
		        COALESCE(g.published_doc, g.working_doc) AS card_doc
		 FROM guides g
		 WHERE g.user_id = ? AND g.taken_down_at IS NULL
		 ORDER BY g.working_updated_at DESC, g.rowid DESC`,
	)
		.bind(session.data.user_id)
		.all<OwnerSummaryRow & { card_doc: string }>();

	return jsonResponse(
		{
			guides: (rows.results ?? []).map((row) => ({
				...ownerSummary(row),
				excerpt: cardExcerpt(row.card_doc),
			})),
		},
		200,
		cors,
	);
}

// ---------- Autosave ----------

type ValidDoc = { ok: true; doc: GuideDoc } | { ok: false; response: Response };

// The working copy's whole validation: nesting depth, the schema, the text
// cap, and that every image `src` names an image row of this guide. The stored
// document is the schema's output, so attributes the schema does not name are
// dropped here.
async function validateDoc(
	env: GuidesEnv,
	guideId: string,
	raw: unknown,
	cors: Record<string, string>,
): Promise<ValidDoc> {
	const refuse = (message: string, code: string): ValidDoc => ({
		ok: false,
		response: errorResponse(message, 400, cors, code),
	});
	if (exceedsGuideDepth(raw)) {
		return refuse("The guide is nested too deeply", "INVALID_GUIDE");
	}
	const prefix = guideImageSrcPrefix(env, guideId);
	const parsed = v.safeParse(guideDocSchema(prefix), raw);
	if (!parsed.success) {
		return refuse(
			`Invalid guide: ${parsed.issues[0]?.message ?? "unknown"}`,
			"INVALID_GUIDE",
		);
	}
	const doc = parsed.output;
	if (guideTextLength(doc) > GUIDE_TEXT_MAX) {
		return refuse(GUIDE_TOO_LONG_MESSAGE, "GUIDE_TOO_LONG");
	}
	const referenced = guideImageIds(doc, guideImageIdOf(prefix));
	if (referenced.length > 0) {
		const stored = await env.SHARE_DB.prepare(
			"SELECT image_id FROM guide_images WHERE guide_id = ?",
		)
			.bind(guideId)
			.all<{ image_id: string }>();
		const have = new Set((stored.results ?? []).map((r) => r.image_id));
		for (const id of referenced) {
			if (!have.has(id)) {
				return refuse(
					"An image in the guide was not uploaded to it",
					"UNKNOWN_IMAGE",
				);
			}
		}
	}
	return { ok: true, doc };
}

// PATCH /v1/guides/:id — save the working copy. Never classified: drafts are
// the author's own, and the gate runs on publish.
//
// `rev` is the working revision the edit was made from. The UPDATE requires
// it, so a save from a second tab that loaded an older revision is refused
// with STALE_DRAFT rather than overwriting the newer text.
export async function handleSaveGuide(
	guideId: string,
	request: Request,
	env: GuidesEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const session = await sessionFromRequest(env, request);
	if (!session) return errorResponse("Unauthorized", 401, cors, "UNAUTHORIZED");
	const userId = session.data.user_id;

	const body = await parseJsonBody(
		request,
		SaveGuideSchema,
		cors,
		SAVE_BODY_MAX_BYTES,
	);
	if (!body.ok) return body.response;

	const row = await loadOwnGuide(env, guideId, userId);
	if (!row) return notFound(cors);

	const valid = await validateDoc(env, guideId, body.body.doc, cors);
	if (!valid.ok) return valid.response;

	const saved = await env.SHARE_DB.prepare(
		`UPDATE guides
		    SET working_title = ?, working_doc = ?,
		        working_rev = working_rev + 1,
		        working_updated_at = datetime('now')
		  WHERE guide_id = ? AND user_id = ? AND working_rev = ?
		    AND taken_down_at IS NULL
		 RETURNING working_rev,
		           ${isoInstantSql("working_updated_at")} AS working_updated_at`,
	)
		.bind(
			body.body.title,
			JSON.stringify(valid.doc),
			guideId,
			userId,
			body.body.rev,
		)
		.first<{ working_rev: number; working_updated_at: string }>();
	if (!saved) {
		return errorResponse(
			"This guide was changed somewhere else. Reload it to get the latest version.",
			409,
			cors,
			"STALE_DRAFT",
		);
	}

	return jsonResponse(
		{ rev: saved.working_rev, updated_at: saved.working_updated_at },
		200,
		cors,
	);
}

// ---------- Publish ----------

// The publish counters read guide_publishes. A real D1Database, as
// countEventsSince takes: EVENTS_DB is the primary binding, and a replica
// session could under-count a publish that just landed (cloud/src/d1.ts).
async function countPublishes(
	db: D1Database,
	userId: string,
	window: "-1 hour" | "-24 hours" | "-30 days",
	filter: "attempts" | "first" | "changes",
): Promise<number> {
	const where =
		filter === "attempts"
			? ""
			: filter === "first"
				? "AND first = 1 AND published = 1"
				: "AND first = 0 AND published = 1";
	const row = await db
		.prepare(
			`SELECT COUNT(*) AS n FROM guide_publishes
			 WHERE user_id = ? AND created_at > datetime('now', ?) ${where}`,
		)
		.bind(userId, window)
		.first<{ n: number }>();
	return row?.n ?? 0;
}

// Words the guide routes use as path segments next to /guides/[slug], which a
// slug must not shadow.
const RESERVED_SLUGS = new Set(["mine", "edit", "new"]);

const SLUG_BASE_MAX = 60;

const slugSuffix = customAlphabet("0123456789abcdefghijklmnopqrstuvwxyz", 6);

// A title as a slug, cut to SLUG_BASE_MAX, or "guide" when slugify leaves
// nothing of the title. A first publish builds the guide's slug from it, and
// a draft's export names its file with it.
function titleSlug(title: string): string {
	const base = slugify(title).slice(0, SLUG_BASE_MAX).replace(/-+$/, "");
	return base === "" ? "guide" : base;
}

// The slugs a first publish tries, in order. The title's own slug first, then
// numbered variants, then a random suffix that a collision cannot repeat.
function slugCandidates(title: string): string[] {
	let base = titleSlug(title);
	if (RESERVED_SLUGS.has(base)) base = `${base}-guide`;
	return [
		base,
		...[2, 3, 4, 5].map((n) => `${base}-${n}`),
		`${base}-${slugSuffix()}`,
	];
}

// POST /v1/guides/:id/publish — run the text gate over the working copy and,
// if it passes, make that text the published version.
//
// Order: the terms, the guide and its revision, the caps, then the classifier.
// Every refusal before the classifier costs a D1 read, against a Clef call
// that costs money.
export async function handlePublishGuide(
	guideId: string,
	request: Request,
	env: GuidesEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const session = await sessionFromRequest(env, request);
	if (!session) return errorResponse("Unauthorized", 401, cors, "UNAUTHORIZED");
	const userId = session.data.user_id;

	const termsRefusal = await termsGate(env, userId, cors);
	if (termsRefusal) return termsRefusal;

	const body = await parseJsonBody(request, PublishGuideSchema, cors);
	if (!body.ok) return body.response;

	const row = await loadOwnGuide(env, guideId, userId);
	if (!row) return notFound(cors);
	if (row.working_rev !== body.body.rev) {
		return errorResponse(
			"This guide was changed somewhere else. Reload it to get the latest version.",
			409,
			cors,
			"STALE_DRAFT",
		);
	}
	const title = row.working_title.trim();
	if (title === "") {
		return errorResponse(
			"Give the guide a title first",
			400,
			cors,
			"TITLE_REQUIRED",
		);
	}
	const doc = JSON.parse(row.working_doc) as GuideDoc;
	if (guideTextLength(doc) === 0) {
		return errorResponse("The guide has no text yet", 400, cors, "EMPTY_GUIDE");
	}

	const first = row.first_published_at == null;
	const db = env.EVENTS_DB;
	if (
		(await countPublishes(db, userId, "-1 hour", "attempts")) >=
		cap(env, "GUIDE_PUBLISH_ATTEMPTS_PER_HOUR", GUIDE_PUBLISH_ATTEMPTS_PER_HOUR)
	) {
		return errorResponse(
			"You've tried to publish a lot this hour. Try again later.",
			429,
			cors,
			"RATE_LIMIT_GUIDE_PUBLISH",
		);
	}
	if (first) {
		const perDay = cap(env, "NEW_GUIDES_PER_DAY", NEW_GUIDES_PER_DAY);
		if ((await countPublishes(db, userId, "-24 hours", "first")) >= perDay) {
			return errorResponse(
				`You can publish ${perDay} new guide${perDay === 1 ? "" : "s"} a day. Try again tomorrow.`,
				429,
				cors,
				"GUIDE_DAILY_LIMIT",
			);
		}
		const per30 = cap(env, "NEW_GUIDES_PER_30_DAYS", NEW_GUIDES_PER_30_DAYS);
		if ((await countPublishes(db, userId, "-30 days", "first")) >= per30) {
			return errorResponse(
				`You can publish ${per30} new guides in 30 days. Try again later.`,
				429,
				cors,
				"GUIDE_MONTHLY_LIMIT",
			);
		}
	} else {
		const perDay = cap(env, "GUIDE_UPDATES_PER_DAY", GUIDE_UPDATES_PER_DAY);
		if ((await countPublishes(db, userId, "-24 hours", "changes")) >= perDay) {
			return errorResponse(
				`You can publish changes ${perDay} times a day. Try again tomorrow.`,
				429,
				cors,
				"GUIDE_UPDATE_LIMIT",
			);
		}
	}

	// Charged before the classifier runs, so a refused publish still counts
	// against the hourly attempt ceiling.
	const attempt = await db
		.prepare(
			`INSERT INTO guide_publishes (guide_id, user_id, first)
			 VALUES (?, ?, ?) RETURNING id`,
		)
		.bind(guideId, userId, first ? 1 : 0)
		.first<{ id: number }>();

	const unavailable = (): Response =>
		errorResponse(
			"Guide screening is unavailable. Try again later.",
			503,
			cors,
			"CLASSIFIER_UNAVAILABLE",
		);
	const clefRequest = buildGuideClefRequest(flattenGuide(title, doc));
	let metered: MeteredResult<ReturnType<typeof readGuideAnswers>>;
	try {
		metered = await runMetered(
			env,
			{
				feature: "guide_text",
				userId,
				ip: null,
				source: null,
				reserved: inputOnlyUsage(clefReservedInputTokens(clefRequest)),
			},
			async (ai) => {
				const value = readGuideAnswers(await ai.run(CLEF_MODEL, clefRequest));
				return { value, usage: inputOnlyUsage(value.inputTokens) };
			},
		);
	} catch (e) {
		logError("guide_classify_failed", e, { guide_id: guideId });
		return unavailable();
	}
	if (!metered.ok) {
		return metered.refusal === "ledger_unavailable"
			? unavailable()
			: classifierBudgetResponse(metered.refusal, "guide_text", cors);
	}
	const { nouls } = metered.value;
	setLogField("clef_input_tokens", metered.value.inputTokens);
	// The scores, beside the verdict, so a refusal can be read against FAIL_AT
	// without sending the text to Clef again.
	for (const id of TEXT_QUESTION_IDS) {
		setLogField(`guide_noul_${id}`, nouls[id]);
	}
	const tripped = textGateTripped(nouls);
	setLogField("guide_verdict", tripped.length === 0 ? "pass" : "fail");
	if (tripped.length > 0) {
		setLogField("guide_tripped", tripped.join(","));
		return errorResponse(
			`This guide can't be published. ${tripped.map((id) => REFUSAL_MESSAGES[id]).join(" ")} Edit it and publish again.`,
			422,
			cors,
			"GUIDE_REJECTED",
			{ questions: tripped },
		);
	}

	// The text that was classified is the text that is published: the copy
	// binds the title and document read above, not a re-read of the working
	// slot, which an autosave may have moved since.
	const publishedDoc = JSON.stringify(doc);
	const publish = (slug: string | null) =>
		env.SHARE_DB.prepare(
			`UPDATE guides
			    SET published_title = ?, published_doc = ?, published_rev = ?,
			        published_at = datetime('now'),
			        first_published_at = COALESCE(first_published_at, datetime('now')),
			        slug = COALESCE(slug, ?)
			  WHERE guide_id = ? AND user_id = ? AND taken_down_at IS NULL
			 RETURNING guide_id`,
		)
			.bind(title, publishedDoc, row.working_rev, slug, guideId, userId)
			.first<{ guide_id: string }>();

	let landed: { guide_id: string } | null = null;
	if (row.slug != null) {
		landed = await publish(null);
	} else {
		for (const candidate of slugCandidates(title)) {
			try {
				landed = await publish(candidate);
				break;
			} catch (e) {
				if (!isUniqueViolation(e, "guides.slug")) throw e;
			}
		}
	}
	if (!landed) return notFound(cors);

	if (attempt) {
		await db
			.prepare("UPDATE guide_publishes SET published = 1 WHERE id = ?")
			.bind(attempt.id)
			.run();
	}
	await recordGuideEvent(env, "guide_publish", userId, request, {
		guide_id: guideId,
		first,
	});

	const published = await loadOwnGuide(env, guideId, userId);
	if (!published) return notFound(cors);
	return jsonResponse({ guide: serializeOwnerGuide(published) }, 200, cors);
}

// ---------- Delete ----------

// DELETE /v1/guides/:id — the author removes their guide, published or not.
// Permanent. The row goes first, then the images out of the bucket and the
// edge: a reader consults the row, so images that outlive it render nowhere.
export async function handleDeleteGuide(
	guideId: string,
	request: Request,
	env: GuidesEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const session = await sessionFromRequest(env, request);
	if (!session) return errorResponse("Unauthorized", 401, cors, "UNAUTHORIZED");
	const userId = session.data.user_id;

	const deleted = await env.SHARE_DB.prepare(
		`DELETE FROM guides
		  WHERE guide_id = ? AND user_id = ? AND taken_down_at IS NULL
		 RETURNING guide_id`,
	)
		.bind(guideId, userId)
		.first<{ guide_id: string }>();
	if (!deleted) return notFound(cors);

	await deleteGuideImages(env, guideId);
	await recordGuideEvent(env, "guide_delete", userId, request, {
		guide_id: guideId,
	});
	return jsonResponse({ ok: true }, 200, cors);
}

// ---------- Export ----------

// GET /v1/guides/:id/export — the author's own copy of their guide (issue
// #447): a ZIP holding the working copy as Markdown (src/lib/guides/
// markdown.ts) and the images it references, under images/, which the
// Markdown links by relative path so the folder reads offline. An image whose
// object is missing from the bucket is left out, and the Markdown still links
// it.
//
// The working copy rather than the published one: it is what the editor
// shows, the export is offered there, and a draft has no other. The editor
// saves before it asks, so the file holds the newest saved working copy.
// That is the author's screen, unless another tab has saved since. The export
// takes no rev: the file is the author's own newest text, and nobody else
// sees it.
//
// Author-only, and answered 404 for anyone else, no such guide or a taken-down
// one, exactly as GET /v1/guides/:id answers.
export async function handleExportGuide(
	guideId: string,
	request: Request,
	env: GuidesEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const session = await sessionFromRequest(env, request);
	if (!session) return errorResponse("Unauthorized", 401, cors, "UNAUTHORIZED");
	const userId = session.data.user_id;

	const row = await loadOwnGuide(env, guideId, userId);
	if (!row) return notFound(cors);

	const exports = await countEventsSince(
		env.EVENTS_DB,
		"guide_export",
		"user_id",
		userId,
	);
	if (exports >= cap(env, "GUIDE_EXPORTS_PER_HOUR", GUIDE_EXPORTS_PER_HOUR)) {
		return errorResponse(
			"You've downloaded a lot of guides this hour. Try again later.",
			429,
			cors,
			"RATE_LIMIT_GUIDE_EXPORT",
		);
	}
	await recordGuideEvent(env, "guide_export", userId, request, null);

	const doc = JSON.parse(row.working_doc) as GuideDoc;
	const imageIdOf = guideImageIdOf(guideImageSrcPrefix(env, guideId));
	const imageIds = guideImageIds(doc, imageIdOf);
	const markdown = guideMarkdown(row.working_title, doc, (src) => {
		const imageId = imageIdOf(src);
		return imageId == null ? src : exportImagePath(imageId);
	});

	// The images are read as the response streams, after emitAccessLog has
	// fired, so the line logs r2_ms 0. r2_op says the route did read R2, as
	// on the streamed save download (streamZipFromR2 in games.ts).
	if (imageIds.length > 0) setLogField("r2_op", "streamed");
	// A published guide's files take its slug, a draft's its title's.
	const name = row.slug ?? titleSlug(row.working_title);
	return zipResponse(
		{ body: guideZipStream(env, guideId, `${name}.md`, markdown, imageIds) },
		`${name}.zip`,
		cors,
		// The author's own document, never for a shared cache.
		"private, no-store",
	);
}

// A function reading the image id out of a guide image's src, or null for a
// src that is not one of this guide's images. The pattern holds the guide's
// prefix, so it is built once per guide.
function guideImageIdOf(prefix: string): (src: string) => string | null {
	const pattern = guideImageSrcPattern(prefix);
	return (src) => pattern.exec(src)?.[1] ?? null;
}

// The ids of the images a document shows, each once.
function guideImageIds(
	doc: GuideDoc,
	imageIdOf: (src: string) => string | null,
): string[] {
	return [
		...new Set(
			guideImageSources(doc)
				.map(imageIdOf)
				.filter((id) => id != null),
		),
	];
}

// An image's path inside the export's ZIP. It is both the entry's name and
// the address the Markdown links to, so the two cannot drift apart.
function exportImagePath(imageId: string): string {
	return `images/${imageId}.webp`;
}

// The export's ZIP, written as the response streams, one image at a time.
//
// zipSync would hold every input and the whole output at once. A guide holds
// up to 20 images of up to 4 MiB (CLEF_MAX_IMAGE_BYTES), so at the cap that
// is ~80 MiB of images plus an ~80 MiB archive, past the Worker's 128 MB
// isolate limit. Streamed, the Worker holds one image. The images are stored
// rather than deflated, because WebP is compressed already.
//
// The reads happen after the handler has returned, so they are outside the
// request's access-log timing, and a failure cannot change the status: it
// errors the stream, and is logged here. The editor reads the body whole
// (downloadResponse in src/lib/api-cloud.ts), so the read rejects and the
// editor's download dialog reports the failure.
function guideZipStream(
	env: GuidesEnv,
	guideId: string,
	markdownName: string,
	markdown: string,
	imageIds: string[],
): ReadableStream<Uint8Array> {
	let zip: Zip;
	let next = 0;
	return new ReadableStream<Uint8Array>({
		start(controller) {
			zip = new Zip((err, chunk, final) => {
				if (err) {
					controller.error(err);
					return;
				}
				controller.enqueue(chunk);
				if (final) controller.close();
			});
			const text = new ZipDeflate(markdownName);
			zip.add(text);
			text.push(strToU8(markdown), true);
			if (imageIds.length === 0) zip.end();
		},
		async pull(controller) {
			while (next < imageIds.length) {
				const imageId = imageIds[next++];
				let bytes: Uint8Array | null;
				try {
					const object = await env.SCREENSHOT_BUCKET.get(
						guideImageKey(guideId, imageId),
					);
					bytes = object ? new Uint8Array(await object.arrayBuffer()) : null;
				} catch (e) {
					logError("guide_export_failed", e, {
						guide_id: guideId,
						image_id: imageId,
					});
					controller.error(e);
					return;
				}
				if (bytes == null) {
					// A save refuses an image with no row, so this is an object
					// lost from the bucket. The Markdown still names it; the rest
					// of the export goes ahead.
					logWarn("guide_export_image_missing", {
						guide_id: guideId,
						image_id: imageId,
					});
					continue;
				}
				const file = new ZipPassThrough(exportImagePath(imageId));
				zip.add(file);
				file.push(bytes, true);
				break;
			}
			if (next >= imageIds.length) zip.end();
		},
	});
}

// ---------- Images ----------

// POST /v1/guides/:id/images — multipart: an `image` part carrying the WebP
// the browser re-encoded, the stored variant a game screenshot uses.
//
// Screened by the screenshot gate (screenImagePart) with no long-edge floor.
// The floor exists for the screenshot strip's tile, which upscales a small
// image. The article renders a guide image at its own size, so a small crop
// is fine there. Only an accept is stored. An image in the review band is
// refused rather than queued: guide text has no admin review step, and an
// image waiting on one would be a hole in a published guide.
export async function handleGuideImageUpload(
	guideId: string,
	request: Request,
	env: GuidesEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const session = await sessionFromRequest(env, request);
	if (!session) return errorResponse("Unauthorized", 401, cors, "UNAUTHORIZED");
	const userId = session.data.user_id;

	const termsRefusal = await termsGate(env, userId, cors);
	if (termsRefusal) return termsRefusal;

	const guide = await env.SHARE_DB.prepare(
		`SELECT guide_id FROM guides
		 WHERE guide_id = ? AND user_id = ? AND taken_down_at IS NULL`,
	)
		.bind(guideId, userId)
		.first<{ guide_id: string }>();
	if (!guide) return notFound(cors);

	const stored = await env.SHARE_DB.prepare(
		"SELECT COUNT(*) AS n FROM guide_images WHERE guide_id = ?",
	)
		.bind(guideId)
		.first<{ n: number }>();
	if ((stored?.n ?? 0) >= GUIDE_IMAGES_MAX) return imageLimit(cors);

	const attempts = await countEventsSince(
		env.EVENTS_DB,
		"guide_image_upload_attempt",
		"user_id",
		userId,
	);
	if (
		attempts >=
		cap(env, "PER_USER_GUIDE_IMAGES_PER_HOUR", PER_USER_GUIDE_IMAGES_PER_HOUR)
	) {
		return errorResponse(
			"You've uploaded a lot of images this hour. Try again later.",
			429,
			cors,
			"RATE_LIMIT_GUIDE_IMAGE_UPLOAD",
		);
	}
	await recordGuideEvent(
		env,
		"guide_image_upload_attempt",
		userId,
		request,
		null,
	);

	let form: FormData;
	try {
		form = await request.formData();
	} catch {
		return errorResponse("Invalid multipart body", 400, cors, "INVALID_FORM");
	}
	const screened = await screenImagePart(
		env,
		{ feature: "guide_image", userId },
		form.get("image"),
		cors,
		{ guide_id: guideId },
		null,
	);
	if (!screened.ok) return screened.response;
	const { bytes, size, verdict, tripped } = screened.image;
	if (verdict !== "accept") {
		return errorResponse(
			verdict === "reject"
				? "That image doesn't look like an Old World screenshot"
				: "The automatic screening couldn't clear that image, so it can't go in a guide",
			422,
			cors,
			"GUIDE_IMAGE_REJECTED",
			{ questions: tripped },
		);
	}

	const imageId = nanoid(21);
	const r2Key = guideImageKey(guideId, imageId);
	const endPut = beginR2Op();
	try {
		await env.SCREENSHOT_BUCKET.put(r2Key, bytes, {
			httpMetadata: { contentType: "image/webp" },
		});
	} catch (e) {
		logError("r2_put_failed", e, { image_id: imageId });
		return errorResponse(
			"Couldn't store that image. Try again.",
			500,
			cors,
			"R2_FAILED",
		);
	} finally {
		endPut();
	}

	// The cap is in the statement, for the race the screenshot INSERT names.
	let inserted: { image_id: string } | null = null;
	try {
		inserted = await env.SHARE_DB.prepare(
			`INSERT INTO guide_images
			   (image_id, guide_id, user_id, r2_key, width, height, size_bytes)
			 SELECT ?, ?, ?, ?, ?, ?, ?
			 WHERE (SELECT COUNT(*) FROM guide_images WHERE guide_id = ?) < ?
			   AND EXISTS (SELECT 1 FROM guides
			               WHERE guide_id = ? AND taken_down_at IS NULL)
			 RETURNING image_id`,
		)
			.bind(
				imageId,
				guideId,
				userId,
				r2Key,
				size.width,
				size.height,
				bytes.byteLength,
				guideId,
				GUIDE_IMAGES_MAX,
				guideId,
			)
			.first<{ image_id: string }>();
	} catch (e) {
		logError("d1_insert_failed", e, { image_id: imageId });
		await deleteGuideImageObject(env, r2Key, imageId);
		return errorResponse(
			"Couldn't save that image. Try again.",
			500,
			cors,
			"D1_FAILED",
		);
	}
	if (!inserted) {
		await deleteGuideImageObject(env, r2Key, imageId);
		return imageLimit(cors);
	}

	return jsonResponse(
		{
			image: {
				image_id: imageId,
				url: guideImageAddress(env, r2Key),
				width: size.width,
				height: size.height,
			},
		},
		201,
		cors,
	);
}

// ---------- Public reads ----------

// The three public reads need no bucket and no classifier. The home panel and
// the profile list need no session either. Narrow on purpose, the shape
// handleFeaturedScreenshots takes: the env type says a session read would
// break the shared cache in front of those routes.
export interface PublicGuidesEnv {
	SHARE_DB: QueryableD1;
	ALLOWED_ORIGINS: string;
}

// The guide page's read also takes the session, to tell its author apart
// (handlePublicGuide).
export interface GuidePageEnv extends PublicGuidesEnv, SessionEnv {}

// A published guide that no takedown has closed. For a query that aliased
// guides as `g`. Shared by every reader of public guides, the report target
// included, so a reader and the report endpoint agree on which guides a
// viewer can see.
export const PUBLISHED_WHERE =
	"g.published_doc IS NOT NULL AND g.taken_down_at IS NULL";

const AUTHOR_COLUMNS = `
	g.user_id, ${displayNameSql("u")} AS author_name, u.slug AS author_slug,
	u.discord_id, u.avatar_hash`;

interface AuthorColumns {
	user_id: string;
	author_name: string;
	author_slug: string | null;
	discord_id: string;
	avatar_hash: string | null;
}

function serializeAuthor(row: AuthorColumns) {
	return {
		user_id: row.user_id,
		display_name: row.author_name,
		slug: row.author_slug,
		avatar_url: buildAvatarUrl(row.discord_id, row.avatar_hash),
	};
}

// The headers the public reads send. A `shared` response is shared-cacheable
// for a minute, with no browser cache so an author's republish shows on
// reload; anything else is `private, no-store`. Vary always names Origin,
// because the CORS headers are origin-specific on a shared response
// (handleFeaturedScreenshots has the reasoning). The guide page's read adds
// Cookie (handlePublicGuide). A minute is also how long a taken-down guide
// can still be served from the edge.
function publicHeaders(
	cors: Record<string, string>,
	shared: boolean,
	vary = "Origin",
) {
	return {
		"Content-Type": "application/json",
		"Cache-Control": shared
			? "public, max-age=0, s-maxage=60"
			: "private, no-store",
		...cors,
		Vary: vary,
	};
}

interface PublicGuideRow extends AuthorColumns {
	guide_id: string;
	slug: string;
	published_title: string;
	published_doc: string;
	published_at: string;
	first_published_at: string;
	featured_at: string | null;
}

// GET /v1/guides/by-slug/:slug — one published guide, as the guide page
// renders it. The body is the same for every reader. Only the author's
// response differs: it is `private, no-store`, so a publish lands them on
// the version they just published rather than a stored copy of the last
// one. Everyone else's is shared-cacheable. `Vary: Cookie` is what keeps
// the author off a stored entry, as on GET /v1/games/:id: no entry is ever
// stored under the author's cookie, because their response is never stored.
export async function handlePublicGuide(
	slug: string,
	request: Request,
	env: GuidePageEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const [session, row] = await Promise.all([
		sessionFromRequest(env, request),
		env.SHARE_DB.prepare(
			`SELECT g.guide_id, g.slug, g.published_title, g.published_doc,
			        ${isoInstantSql("g.published_at")} AS published_at,
			        ${isoInstantSql("g.first_published_at")} AS first_published_at,
			        g.featured_at, ${AUTHOR_COLUMNS}
			 FROM guides g
			 JOIN users u ON u.user_id = g.user_id
			 WHERE g.slug = ? AND ${PUBLISHED_WHERE}`,
		)
			.bind(slug)
			.first<PublicGuideRow>(),
	]);
	if (!row) {
		return errorResponse("That guide is gone", 404, cors, "NOT_FOUND");
	}
	return new Response(
		JSON.stringify({
			guide: {
				guide_id: row.guide_id,
				slug: row.slug,
				title: row.published_title,
				doc: JSON.parse(row.published_doc) as GuideDoc,
				published_at: row.published_at,
				first_published_at: row.first_published_at,
				// Whether the guide leads the home panel, for the admin control on
				// its page. Sent to every viewer, as the screenshot payloads send
				// `featured`: it is a fact about the row, and the home page already
				// shows it.
				featured: row.featured_at != null,
				author: serializeAuthor(row),
			},
		}),
		{
			status: 200,
			headers: publicHeaders(
				cors,
				session?.data.user_id !== row.user_id,
				"Cookie, Origin",
			),
		},
	);
}

// What a guide's link-preview card draws (og-card/guide-card-svg.ts).
export interface PublicGuideCard {
	title: string;
	author_name: string;
	first_published_at: string;
	excerpt: string;
}

// One guide's card, with the `published_at` its URL is versioned by
// (GET /v1/guides/:id/card.png). Null for no such guide, a draft or a
// taken-down one: the card goes to whoever holds its URL, so it follows the
// public reads' rule. `published_at` is formatted as handlePublicGuide sends
// it, which is the value the guide page builds the URL from.
export async function readPublicGuideCard(
	db: QueryableD1,
	guideId: string,
): Promise<(PublicGuideCard & { published_at: string }) | null> {
	const row = await db
		.prepare(
			`SELECT g.published_title AS title, g.published_doc,
			        ${displayNameSql("u")} AS author_name,
			        ${isoInstantSql("g.first_published_at")} AS first_published_at,
			        ${isoInstantSql("g.published_at")} AS published_at
			 FROM guides g
			 JOIN users u ON u.user_id = g.user_id
			 WHERE g.guide_id = ? AND ${PUBLISHED_WHERE}`,
		)
		.bind(guideId)
		.first<
			Omit<PublicGuideCard, "excerpt"> & {
				published_at: string;
				published_doc: string;
			}
		>();
	if (!row) return null;
	const { published_doc, ...card } = row;
	return {
		...card,
		excerpt: guideExcerpt(
			JSON.parse(published_doc) as GuideDoc,
			CARD_IMAGE_EXCERPT_CHARS,
		),
	};
}

interface HomeGuideRow extends AuthorColumns {
	guide_id: string;
	slug: string;
	published_title: string;
	published_doc: string;
	first_published_at: string;
	featured_at: string | null;
}

// GET /v1/guides — the home panel: featured guides first, newest star first,
// then the newest guides by first publish. By first publish rather than by
// latest, so republishing a guide does not move it to the top.
//
// Viewer-independent and shared-cacheable, and best-effort for the featured
// strip's reason: a D1 hiccup drops the panel rather than failing the home
// page, and the failure is not stored for other visitors.
export async function handleHomeGuides(
	request: Request,
	env: PublicGuidesEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	let guides: unknown[] = [];
	let failed = false;
	try {
		const rows = await env.SHARE_DB.prepare(
			`SELECT g.guide_id, g.slug, g.published_title, g.published_doc,
			        ${isoInstantSql("g.first_published_at")} AS first_published_at,
			        g.featured_at, ${AUTHOR_COLUMNS}
			 FROM guides g
			 JOIN users u ON u.user_id = g.user_id
			 WHERE ${PUBLISHED_WHERE}
			 ORDER BY (g.featured_at IS NULL), g.featured_at DESC,
			          g.first_published_at DESC, g.rowid DESC
			 LIMIT ?`,
		)
			.bind(HOME_GUIDES)
			.all<HomeGuideRow>();
		guides = (rows.results ?? []).map((row) => ({
			guide_id: row.guide_id,
			slug: row.slug,
			title: row.published_title,
			excerpt: cardExcerpt(row.published_doc),
			first_published_at: row.first_published_at,
			featured: row.featured_at != null,
			author: serializeAuthor(row),
		}));
	} catch (e) {
		logError("home_guides_fetch_failed", e);
		failed = true;
	}
	return new Response(JSON.stringify({ guides }), {
		status: 200,
		headers: publicHeaders(cors, !failed),
	});
}

interface UserGuideRow {
	guide_id: string;
	slug: string;
	published_title: string;
	published_doc: string;
	first_published_at: string;
}

// GET /v1/users/:user_id/guides — one author's published guides, for the
// Guides tab a visitor sees on their profile. The author's own tab reads
// GET /v1/users/me/guides instead, which carries the drafts. Newest first
// publish first, the home panel's order and for its reason. No LIMIT: the
// publish caps bound how fast one author's list grows.
//
// Viewer-independent and shared-cacheable, like the other two public reads.
// An id that names no user is an empty list rather than a 404: the profile
// read is where "no such user" is answered, and this route never runs
// without it.
export async function handleUserGuides(
	userId: string,
	request: Request,
	env: PublicGuidesEnv,
): Promise<Response> {
	const cors = cloudCorsHeaders(env, request);
	const rows = await env.SHARE_DB.prepare(
		`SELECT g.guide_id, g.slug, g.published_title, g.published_doc,
		        ${isoInstantSql("g.first_published_at")} AS first_published_at
		 FROM guides g
		 WHERE g.user_id = ? AND ${PUBLISHED_WHERE}
		 ORDER BY g.first_published_at DESC, g.rowid DESC`,
	)
		.bind(userId)
		.all<UserGuideRow>();
	return new Response(
		JSON.stringify({
			guides: (rows.results ?? []).map((row) => ({
				guide_id: row.guide_id,
				slug: row.slug,
				title: row.published_title,
				excerpt: cardExcerpt(row.published_doc),
				first_published_at: row.first_published_at,
			})),
		}),
		{ status: 200, headers: publicHeaders(cors, true) },
	);
}

// ---------- Audit ----------

// The feature's own insert, the recordScreenshotEvent shape: a closed
// event-type union, and a failure logged rather than thrown. Exported because
// moderation.ts writes these events too.
export async function recordGuideEvent(
	env: EventsEnv,
	eventType:
		| "guide_publish"
		| "guide_delete"
		| "guide_export"
		| "guide_image_upload_attempt"
		| "guide_report"
		| "guide_moderate",
	userId: string,
	request: Request,
	metadata: Record<string, unknown> | null,
): Promise<void> {
	try {
		await env.EVENTS_DB.prepare(
			`INSERT INTO events (event_type, user_id, ip_address, metadata)
			 VALUES (?, ?, ?, ?)`,
		)
			.bind(
				eventType,
				userId,
				getClientIp(request),
				metadata == null ? null : JSON.stringify(metadata),
			)
			.run();
	} catch (e) {
		logError("audit_event_log_failed", e, { event_type: eventType });
	}
}
