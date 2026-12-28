// POST /v1/discord/interactions — the Discord application's Interactions
// Endpoint (issue #520). Discord posts each slash command and button click here;
// the bot never connects to the Gateway.
//
// The /per-ankh ask command answers a stats question in the channel with the
// result Explore gives for it on /stats/explore. The question is charged to the
// asker's Per-Ankh account, against the limits and AI budgets a question asked
// on the site spends (checkAsk and translateAsk, query/handlers.ts).
//
// The path of a /per-ankh ask:
//   1. Verify the signature (verify.ts). A failure is a 401. Answer a PING.
//   2. Refuse an interaction from any server but DISCORD_GUILD_ID.
//   3. Find the account by the invoking user's Discord id. There is no
//      linking flow: `users.discord_id` is unique, and an account exists only
//      for someone who has signed in.
//   4. Spend the per-account hourly limit, then run the checks that need no
//      model call.
//   5. Answer with a deferred message. Discord needs the first response within
//      3 seconds, and the interaction token edits it for 15 minutes after.
//   6. Behind ctx.waitUntil: the metered model call on a cache miss, the
//      query and the chart, bounded together by ASK_ANSWER_DEADLINE_MS, then
//      the edit of the deferred message.
//
// The refusal of an unsupported question has a Show button beside each
// suggestion. A click takes steps 1 to 3 and the hourly limit, for the account
// of whoever clicked, then posts the suggestion's answer as a new message by
// steps 5 and 6. It makes no model call, so the ask limits, the AI budgets and
// the off switch do not apply to it.
//
// A refusal before step 5 is a reply only the invoking user sees. The deferred
// message is public, so everything after it is too, the answer and any refusal.
// A public answer shows nothing a channel reader could not see on the site:
// GET /v1/query answers every signed-in viewer the same, and sign-in is open
// to every member of the server.
//
// The route is active only when DISCORD_PUBLIC_KEY is set. Discord cannot
// reach a local Worker, so local coverage is the test suite.

import * as v from "valibot";
import { describeDraft } from "../../../src/lib/query/describe";
import { ASK_UNMATCHED_LEAD } from "../../../src/lib/query/copy";
import { withDeadline } from "../deadline";
import { DISCORD_API } from "../discord-guild";
import { countEventsSince } from "../games";
import { logError, logEvent, setLogField, setUserId } from "../log";
import { renderCardPng } from "../og-card/raster";
import type { CachedAnswer } from "../query/ask-cache";
import { serializeCatalog } from "../query/catalog";
import {
	ASK_UNAVAILABLE,
	askOutcomeFields,
	checkAsk,
	loadSelectionRosters,
	runQuery,
	selectionShapeFields,
	translateAsk,
	unsupportedFields,
	type Asker,
	type AskGate,
	type QueryAskEnv,
} from "../query/handlers";
import { parseSelection, type QuerySelection } from "../query/select";
import { ceilingFrom } from "../read-budget";
import { InteractionSchema } from "../schemas/discord";
import { AskQuestionSchema } from "../schemas/query";
import { errorResponse, jsonResponse, readBodyCapped } from "../util";
import {
	answerRows,
	buildAnswerReply,
	CHART_FILENAME,
	escapeMarkdown,
	suggestedSelection,
	textMessage,
	unsupportedMessage,
	type AnswerReply,
	type DiscordMessage,
} from "./ask-reply";
import {
	ASK_QUESTION_OPTION,
	ASK_SUBCOMMAND_NAME,
	COMMAND_NAME,
} from "./commands";
import {
	SIGNATURE_HEADER,
	TIMESTAMP_HEADER,
	verifyInteractionSignature,
} from "./verify";

export interface DiscordInteractionsEnv extends QueryAskEnv {
	// The application's Ed25519 public key, in hex. Prod and staging are
	// separate applications, so each has its own. Unset switches the route off.
	DISCORD_PUBLIC_KEY?: string;
	// The application id, which the reply's webhook URL carries.
	DISCORD_CLIENT_ID: string;
	// The one server the bot answers in.
	DISCORD_GUILD_ID?: string;
	// The environment's site, which the replies link to.
	FRONTEND_ORIGIN: string;
	// Optional: unset falls back to the constant below.
	PER_USER_DISCORD_ASKS_PER_HOUR?: string;
}

// Per account, /per-ankh ask commands and Show clicks in the last hour, counted
// as `discord_ask` events. On the site, a query run is limited per IP
// (AD_HOC_QUERY_PER_HOUR) and served from the edge cache. Here every request
// comes from Discord's servers, and a cached ask answer skips the ask limits,
// so without this nothing would limit how often one account runs a query, draws
// a chart and posts to the channel.
//
// The default only — read the effective value with discordAsksPerHour().
export const PER_USER_DISCORD_ASKS_PER_HOUR = 30;

function discordAsksPerHour(env: DiscordInteractionsEnv): number {
	return ceilingFrom(
		env.PER_USER_DISCORD_ASKS_PER_HOUR,
		PER_USER_DISCORD_ASKS_PER_HOUR,
		"PER_USER_DISCORD_ASKS_PER_HOUR",
	);
}

// The largest body the route reads. The signature covers the body, so the
// body is read before the caller is known to be Discord, and this bounds what
// any other caller can make the Worker buffer. A command carries one text option.
// A click carries the message its button is on, whose text Discord caps at 4,000
// characters.
const MAX_BODY_BYTES = 64 * 1024;

// How long the answer may take to build before a refusal replaces it: the
// model call, the query and the chart together. It is the waitUntil limit
// (WAIT_UNTIL_LIMIT_MS, src/lib/momentum-summary/limits.ts) less the time
// kept for the edit after it. Work that reaches that limit is cancelled
// without running sendReply's catch, which would leave the channel on the
// loading state.
const ASK_ANSWER_DEADLINE_MS = 15_000;

// How long one edit of the deferred message may take, its retries included.
// Two edits, the answer's and the refusal's, have to fit in what
// ASK_ANSWER_DEADLINE_MS leaves of the waitUntil limit.
const EDIT_DEADLINE_MS = 7_000;

// The waits before each retry of an edit that got a 404. Discord creates the
// deferred message after it has our response, and a cached answer can be ready
// before that.
const EDIT_RETRY_WAITS_MS = [250, 500, 1_000, 1_500];

// What the channel sees when a clicked suggestion's answer is late or fails.
const SHOW_UNAVAILABLE_MESSAGE = "This suggestion can't be shown right now";

// Discord's InteractionType and InteractionCallbackType.
const PING = 1;
const APPLICATION_COMMAND = 2;
const MESSAGE_COMPONENT = 3;
const PONG = 1;
const CHANNEL_MESSAGE = 4;
const DEFERRED_CHANNEL_MESSAGE = 5;

// Discord calls this route from its servers, so no response carries CORS
// headers.
const NO_CORS: Record<string, string> = {};

// A refusal only the invoking user sees. It is a 200, so its code goes on the
// access line here, where errorResponse would have put it.
function ephemeralRefusal(code: string, content: string): Response {
	setLogField("ask_refusal", code);
	return jsonResponse(
		{ type: CHANNEL_MESSAGE, data: textMessage(content, "ephemeral") },
		200,
		NO_CORS,
	);
}

// Count one command or click against the account's hourly limit
// (PER_USER_DISCORD_ASKS_PER_HOUR). Returns the refusal when the limit is spent.
async function spendHourlyLimit(
	env: DiscordInteractionsEnv,
	userId: string,
): Promise<Response | null> {
	// Counted before any other work and recorded fire-and-forget, in the order
	// the per-account read budgets keep (spendAccountBudget, games-browse.ts).
	const perHour = discordAsksPerHour(env);
	if (
		(await countEventsSince(env.EVENTS_DB, "discord_ask", "user_id", userId)) >=
		perHour
	) {
		return ephemeralRefusal(
			"RATE_LIMIT_DISCORD_ASK",
			`You've used the bot ${perHour} times in the last hour — try again later`,
		);
	}
	env.EVENTS_DB.prepare(
		`INSERT INTO events (event_type, user_id) VALUES ('discord_ask', ?)`,
	)
		.bind(userId)
		.run()
		.catch((e: unknown) => {
			logError("audit_event_log_failed", e, {
				event_type: "discord_ask",
				user_id: userId,
			});
		});
	return null;
}

export async function handleDiscordInteraction(
	request: Request,
	env: DiscordInteractionsEnv,
	ctx: ExecutionContext,
): Promise<Response> {
	const publicKey = env.DISCORD_PUBLIC_KEY;
	if (!publicKey) {
		return errorResponse("Not found", 404, NO_CORS, "NOT_FOUND");
	}

	// The signature covers the raw body, so it is read as text and parsed only
	// once it has verified.
	const bytes = await readBodyCapped(request, MAX_BODY_BYTES);
	if (!bytes) {
		return errorResponse(
			"Request body too large",
			413,
			NO_CORS,
			"BODY_TOO_LARGE",
		);
	}
	const body = new TextDecoder().decode(bytes);
	const verified = await verifyInteractionSignature(
		publicKey,
		request.headers.get(SIGNATURE_HEADER),
		request.headers.get(TIMESTAMP_HEADER),
		body,
	);
	if (!verified) {
		return errorResponse(
			"Invalid request signature",
			401,
			NO_CORS,
			"INVALID_SIGNATURE",
		);
	}

	let json: unknown;
	try {
		json = JSON.parse(body);
	} catch {
		return errorResponse("Invalid JSON", 400, NO_CORS, "INVALID_JSON");
	}
	const parsed = v.safeParse(InteractionSchema, json);
	if (!parsed.success) {
		return errorResponse("Invalid interaction", 400, NO_CORS, "INVALID_BODY");
	}
	const interaction = parsed.output;

	if (interaction.type === PING) {
		return jsonResponse({ type: PONG }, 200, NO_CORS);
	}
	const discordUserId = interaction.member?.user.id;
	if (
		(interaction.type !== APPLICATION_COMMAND &&
			interaction.type !== MESSAGE_COMPONENT) ||
		!interaction.data ||
		!interaction.token ||
		// A guild interaction always carries the member. Without one there is
		// nobody to charge.
		!discordUserId
	) {
		return errorResponse(
			"Unsupported interaction",
			400,
			NO_CORS,
			"INVALID_BODY",
		);
	}
	const { data, token } = interaction;

	// The bot serves one server. An interaction from anywhere else is refused,
	// and so is every interaction when no server is set.
	if (!env.DISCORD_GUILD_ID || interaction.guild_id !== env.DISCORD_GUILD_ID) {
		return ephemeralRefusal(
			"WRONG_GUILD",
			"This command is not available in this server.",
		);
	}
	const isClick = interaction.type === MESSAGE_COMPONENT;
	// Discord sends the one invoked subcommand as the first option.
	const subcommand = data.options?.[0];
	if (
		!isClick &&
		(data.name !== COMMAND_NAME || subcommand?.name !== ASK_SUBCOMMAND_NAME)
	) {
		return ephemeralRefusal("UNKNOWN_COMMAND", "Unknown command.");
	}

	const account = await env.SHARE_DB.prepare(
		"SELECT user_id FROM users WHERE discord_id = ?",
	)
		.bind(discordUserId)
		.first<{ user_id: string }>();
	if (!account) {
		return ephemeralRefusal(
			"NO_ACCOUNT",
			`Sign in at ${env.FRONTEND_ORIGIN} first, then try again.`,
		);
	}
	const userId = account.user_id;
	setUserId(userId);

	if (isClick) {
		// The click carries the bot's own message. The selection still gets the
		// parse a hand-built URL gets, because a deploy since the message was
		// sent can have changed the catalog.
		const canonical = suggestedSelection(
			interaction.message,
			data.custom_id ?? "",
		);
		const parsedSelection =
			canonical === null
				? null
				: parseSelection(new URLSearchParams(canonical));
		if (canonical === null || !parsedSelection?.ok) {
			return ephemeralRefusal(
				"INVALID_SUGGESTION",
				"This suggestion can't be shown. Ask the question again.",
			);
		}
		const limited = await spendHourlyLimit(env, userId);
		if (limited) return limited;
		setLogField("ask_suggestion_shown", canonical);
		const { selection } = parsedSelection;
		ctx.waitUntil(
			sendReply(env, token, SHOW_UNAVAILABLE_MESSAGE, () =>
				buildSelectionReply(env, null, { selection, canonical }),
			),
		);
		return jsonResponse({ type: DEFERRED_CHANNEL_MESSAGE }, 200, NO_CORS);
	}

	// Discord enforces the option's max_length, and the site's own schema
	// checks it again here.
	const question = v.safeParse(AskQuestionSchema, {
		question: subcommand?.options?.find((o) => o.name === ASK_QUESTION_OPTION)
			?.value,
	});
	if (!question.success) {
		return ephemeralRefusal("INVALID_BODY", question.issues[0].message);
	}

	const limited = await spendHourlyLimit(env, userId);
	if (limited) return limited;

	const asker: Asker = { userId, ip: null, source: "discord" };
	const gate = await checkAsk(env, question.output.question, asker);
	if (gate.kind === "refused") {
		return ephemeralRefusal(gate.refusal.code, gate.refusal.message);
	}

	// The question text, verbatim, on this route's line: the exception
	// translateAsk describes. Set here because the model call runs after the
	// access line is written.
	setLogField("ask_question", question.output.question);
	ctx.waitUntil(
		sendReply(env, token, ASK_UNAVAILABLE.message, () =>
			buildReply(env, question.output.question, asker, gate),
		),
	);
	// No ephemeral flag: the channel sees a loading state, then the answer.
	return jsonResponse({ type: DEFERRED_CHANNEL_MESSAGE }, 200, NO_CORS);
}

// Everything after the deferred response. The reply is built under a
// deadline and then sent, and a reply that is late or fails to build or send
// is replaced by `failureMessage`. So the deferred message is edited
// unless Discord refuses both edits, or an edit is still pending at the
// waitUntil limit.
async function sendReply(
	env: DiscordInteractionsEnv,
	token: string,
	failureMessage: string,
	build: () => Promise<AnswerReply>,
): Promise<void> {
	try {
		const reply = await withDeadline(build(), ASK_ANSWER_DEADLINE_MS);
		await editOriginal(env, token, reply.message, reply.chart);
	} catch (e) {
		logError("discord_ask_failed", e);
		await editOriginal(
			env,
			token,
			textMessage(failureMessage, "public"),
			null,
		).catch((err: unknown) => {
			logError("discord_ask_refusal_failed", err);
		});
	}
}

// A refusal the channel sees. The code goes on an event line, because the
// access line can be written before this runs.
function publicRefusal(code: string, content: string): AnswerReply {
	logEvent("info", "discord_ask_refused", { ask_refusal: code });
	return { message: textMessage(content, "public"), chart: null };
}

// The answer to a checked selection: the query and the chart. `question` is
// null for a shown suggestion.
async function buildSelectionReply(
	env: DiscordInteractionsEnv,
	question: string | null,
	answer: { selection: QuerySelection; canonical: string },
): Promise<AnswerReply> {
	const run = await runQuery(
		env.SHARE_DB,
		new URLSearchParams(answer.canonical),
	);
	if (!run.ok) return publicRefusal(run.code, escapeMarkdown(run.message));

	const rosters = await loadSelectionRosters(env.SHARE_DB, [answer.selection]);
	return buildAnswerReply(
		{
			question,
			described: describeDraft(answer.selection, serializeCatalog(rosters)),
			rows: answerRows(run.answer, run.source),
			selection: run.answer.selection,
			origin: env.FRONTEND_ORIGIN,
		},
		renderCardPng,
	);
}

// The public edit of the deferred message: the answer, or a refusal as text.
// The model call on a cache miss, then the query and the chart.
async function buildReply(
	env: DiscordInteractionsEnv,
	question: string,
	asker: Asker,
	gate: Exclude<AskGate, { kind: "refused" }>,
): Promise<AnswerReply> {
	let answer: CachedAnswer;
	if (gate.kind === "cached") {
		answer = gate.answer;
	} else {
		const translated = await translateAsk(env, question, asker, gate);
		if (!translated.ok) {
			return publicRefusal(translated.refusal.code, translated.refusal.message);
		}
		const { outcome } = translated;
		// On an event line, because the access line was written before the
		// model call returned. The selection's shape goes with the outcome
		// for the same reason: runQuery sets it on the access line, which
		// only a cached answer reaches in time.
		logEvent("info", "discord_ask_translated", {
			...askOutcomeFields(outcome),
			...(outcome.kind === "selection"
				? selectionShapeFields(outcome.selection)
				: {}),
		});
		if (outcome.kind === "failed") {
			// The message can quote the typed name and name accounts.
			return publicRefusal(
				"ASK_UNMATCHED",
				`${ASK_UNMATCHED_LEAD} ${escapeMarkdown(outcome.message)}`,
			);
		}
		answer = outcome;
	}
	if (answer.kind === "unsupported") {
		logEvent("info", "discord_ask_refused", {
			ask_refusal: "ASK_UNSUPPORTED",
			...unsupportedFields(answer),
		});
		const selections = answer.suggestions.map((s) => s.selection);
		const catalog = serializeCatalog(
			await loadSelectionRosters(env.SHARE_DB, selections),
		);
		return {
			message: unsupportedMessage({
				reason: answer.reason,
				suggestions: answer.suggestions.map((s) => ({
					described: describeDraft(s.selection, catalog),
					selection: s.canonical,
				})),
				origin: env.FRONTEND_ORIGIN,
			}),
			chart: null,
		};
	}

	return buildSelectionReply(env, question, answer);
}

// Edit the deferred message through the interaction's webhook, which needs no
// bot token and no channel permission. With a chart the request is
// multipart, so it can carry the file the media gallery points at. A 404 is
// retried (EDIT_RETRY_WAITS_MS), and any other refusal throws at once.
async function editOriginal(
	env: DiscordInteractionsEnv,
	token: string,
	message: DiscordMessage,
	chart: Uint8Array | null,
): Promise<void> {
	let init: RequestInit;
	if (chart) {
		const form = new FormData();
		form.set("payload_json", JSON.stringify(message));
		form.set(
			"files[0]",
			new Blob([chart], { type: "image/png" }),
			CHART_FILENAME,
		);
		init = { method: "PATCH", body: form };
	} else {
		init = {
			method: "PATCH",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(message),
		};
	}
	const signal = AbortSignal.timeout(EDIT_DEADLINE_MS);
	for (let attempt = 0; ; attempt++) {
		const res = await fetch(
			`${DISCORD_API}/webhooks/${env.DISCORD_CLIENT_ID}/${token}/messages/@original`,
			{ ...init, signal },
		);
		if (res.ok) {
			await res.body?.cancel();
			return;
		}
		const body = (await res.json().catch(() => null)) as {
			code?: unknown;
		} | null;
		if (res.status !== 404 || attempt >= EDIT_RETRY_WAITS_MS.length) {
			const code = typeof body?.code === "number" ? body.code : "none";
			throw new Error(
				`Discord answered ${res.status} (code ${code}) to the message edit`,
			);
		}
		await scheduler.wait(EDIT_RETRY_WAITS_MS[attempt], { signal });
	}
}
