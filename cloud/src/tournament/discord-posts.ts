// The Discord bot's tournament posts (issue #548): the daily posts, the
// 15-minute posts for newly scheduled sittings, and the admin's click. The
// rules are in docs/tournament-rules.md, and the text is built in
// src/lib/tournament/sesh.ts, which the matches page's copy buttons share.
//
// A post pings, so `allowed_mentions` names exactly the role and the players
// each message mentions. A display name or a caster's free text that looks like
// a mention pings nobody.

import {
	needsCastersPost,
	partInstant,
	sittingsPost,
	upcomingPartsAt,
	upcomingPost,
	type SeshLine,
	type SeshPost,
} from "../../../src/lib/tournament/sesh";
import {
	DISCORD_API,
	readDiscordError,
	type GuildGateEnv,
} from "../discord-guild";
import { logError, logWarn } from "../log";
import {
	loadMatches,
	loadSlots,
	parseParts,
	slotDisplayName,
	type DiscordConfigRow,
	type TournamentEnv,
} from "./data";
import {
	adminSlotIdentities,
	loadUserIdentitiesForMatches,
	serializeMatch,
} from "./public";

// The cron patterns the two jobs run on. index.ts dispatches on them by exact
// match, for the reason RETENTION_CRON gives, and they are kept in step by eye
// with both `crons` lists in wrangler.toml.
//
// 05:07 UTC is just after midnight Eastern Standard Time.
export const DISCORD_DAILY_CRON = "7 5 * * *";
export const DISCORD_NEW_PARTS_CRON = "*/15 * * * *";

// The Discord limit on one message's content.
export const MESSAGE_MAX = 2000;

export type DiscordPostsEnv = TournamentEnv &
	Pick<GuildGateEnv, "DISCORD_BOT_TOKEN">;

type AnnouncementKind = "casters" | "viewers";

type PostMatch = ReturnType<typeof serializeMatch>;
type Post = SeshPost<PostMatch>;
type PostLine = SeshLine<PostMatch>;

// ---------- Text ----------

interface PostInputs {
	matches: PostMatch[];
	slotLabels: Record<string, string>;
}

// The matches a post can list, in the shape the matches page gives the same
// text builders for an admin. Decided matches are in no post, so they are
// dropped before the identity lookup.
async function loadPostInputs(
	env: TournamentEnv,
	tournamentId: string,
): Promise<PostInputs> {
	const [allMatches, slots] = await Promise.all([
		loadMatches(env, tournamentId),
		loadSlots(env, tournamentId),
	]);
	const pending = allMatches.filter((m) => m.status === "pending");
	const partsByMatchId = new Map(
		pending.map((m) => [m.match_id, parseParts(m)]),
	);
	const identityByUserId = await loadUserIdentitiesForMatches(
		env,
		pending,
		partsByMatchId,
	);
	const slotIdentities = adminSlotIdentities(true, slots);
	const slotLabels: Record<string, string> = {};
	for (const s of slots) {
		const name = slotDisplayName(s);
		if (name) slotLabels[s.slot_id] = name;
	}
	return {
		matches: pending.map((m) =>
			serializeMatch(
				m,
				identityByUserId,
				undefined,
				slotIdentities,
				partsByMatchId.get(m.match_id),
			),
		),
		slotLabels,
	};
}

// The next run of the daily job after `now`, read off its own pattern.
export function nextDailyRun(now: number): number {
	const [minute, hour] = DISCORD_DAILY_CRON.split(" ").map(Number);
	const next = new Date(now);
	next.setUTCHours(hour, minute, 0, 0);
	if (next.getTime() <= now) next.setUTCDate(next.getUTCDate() + 1);
	return next.getTime();
}

// ---------- Messages ----------

export interface DiscordMessage {
	content: string;
	allowed_mentions: { parse: []; roles: string[]; users: string[] };
	// The post's lines this message carries.
	lines: PostLine[];
}

function mentionedPlayers(lines: PostLine[]): string[] {
	const ids = new Set<string>();
	for (const { match } of lines) {
		if (match?.slot_a_discord_id) ids.add(match.slot_a_discord_id);
		if (match?.slot_b_discord_id) ids.add(match.slot_b_discord_id);
	}
	// A Set because Discord refuses a repeated id.
	return [...ids];
}

// A post as the messages it is sent in, split between lines. The role mention
// is the first line of the first message only.
export function toMessages(post: Post, roleId: string): DiscordMessage[] {
	const chunks: PostLine[][] = [];
	let current: PostLine[] = [{ text: `<@&${roleId}>` }];
	let length = current[0].text.length;
	for (const line of post.lines) {
		// A line past the limit alone would be refused on every run. Its tail is
		// stream links, so cutting it loses no mention or time.
		const text = line.text.slice(0, MESSAGE_MAX);
		if (length + 1 + text.length > MESSAGE_MAX) {
			chunks.push(current);
			current = [];
			length = -1; // no newline before a message's first line
		}
		current.push({ ...line, text });
		length += 1 + text.length;
	}
	chunks.push(current);
	return chunks.map((lines, i) => ({
		content: lines.map((l) => l.text).join("\n"),
		allowed_mentions: {
			parse: [],
			roles: i === 0 ? [roleId] : [],
			users: mentionedPlayers(lines),
		},
		lines,
	}));
}

// Sends one message. Never throws: a refusal or a request that never landed is
// logged and answered false.
async function sendMessage(
	botToken: string,
	channelId: string,
	message: DiscordMessage,
	tournamentId: string,
): Promise<boolean> {
	let failure: Awaited<ReturnType<typeof readDiscordError>>;
	try {
		const res = await fetch(`${DISCORD_API}/channels/${channelId}/messages`, {
			method: "POST",
			headers: {
				Authorization: `Bot ${botToken}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				content: message.content,
				allowed_mentions: message.allowed_mentions,
			}),
		});
		if (res.ok) {
			await res.body?.cancel();
			return true;
		}
		failure = await readDiscordError(res);
	} catch {
		failure = { status: 0, code: null, retryAfterSeconds: null };
	}
	logWarn("discord_post_failed", {
		tournament_id: tournamentId,
		channel_id: channelId,
		status: failure.status,
		code: failure.code,
		retry_after: failure.retryAfterSeconds,
	});
	return false;
}

export interface SendResult {
	sent: number;
	failed: boolean;
}

// Sends a post's messages in order and stops at the first failure. `onSent`
// runs after each message that lands, with the lines it carried. A post that
// lists no sitting is not sent.
async function sendPost(
	botToken: string,
	target: { tournamentId: string; channelId: string; roleId: string },
	post: Post,
	onSent?: (lines: PostLine[]) => Promise<void>,
): Promise<SendResult> {
	if (post.scheduledCount === 0) return { sent: 0, failed: false };
	let sent = 0;
	for (const message of toMessages(post, target.roleId)) {
		const ok = await sendMessage(
			botToken,
			target.channelId,
			message,
			target.tournamentId,
		);
		if (!ok) return { sent, failed: true };
		sent++;
		await onSent?.(message.lines);
	}
	return { sent, failed: false };
}

// ---------- Announcements ----------

type Sitting = { match: PostMatch; part: PostMatch["parts"][number] };

// The primary key of a sitting's announcement within its kind, or null for a
// part with no usable time.
function announcementKey({ match, part }: Sitting): {
	matchId: string;
	partId: string;
	scheduledAt: string;
} | null {
	const t = partInstant(part);
	if (t == null) return null;
	return {
		matchId: match.match_id,
		partId: part.id,
		scheduledAt: new Date(t).toISOString(),
	};
}

async function loadAnnounced(
	env: TournamentEnv,
	tournamentId: string,
	kind: AnnouncementKind,
): Promise<(sitting: Sitting) => boolean> {
	const res = await env.SHARE_DB.prepare(
		`SELECT a.match_id, a.part_id, a.scheduled_at
		 FROM tournament_match_announcements a
		 JOIN tournament_matches m ON m.match_id = a.match_id
		 JOIN tournament_rounds r ON r.round_id = m.round_id
		 WHERE r.tournament_id = ? AND a.kind = ?`,
	)
		.bind(tournamentId, kind)
		.all<{ match_id: string; part_id: string; scheduled_at: string }>();
	const seen = new Set(
		(res.results ?? []).map(
			(r) => `${r.match_id}|${r.part_id}|${r.scheduled_at}`,
		),
	);
	return (sitting) => {
		const key = announcementKey(sitting);
		return (
			key !== null &&
			seen.has(`${key.matchId}|${key.partId}|${key.scheduledAt}`)
		);
	};
}

async function recordAnnounced(
	env: TournamentEnv,
	kind: AnnouncementKind,
	lines: PostLine[],
): Promise<void> {
	const statements = lines.flatMap(({ match, part }) => {
		const key = match && part ? announcementKey({ match, part }) : null;
		if (key === null) return [];
		return [
			// DO NOTHING because the daily post lists sittings already announced.
			env.SHARE_DB.prepare(
				`INSERT INTO tournament_match_announcements
				   (match_id, part_id, kind, scheduled_at)
				 VALUES (?, ?, ?, ?)
				 ON CONFLICT DO NOTHING`,
			).bind(key.matchId, key.partId, kind, key.scheduledAt),
		];
	});
	if (statements.length > 0) await env.SHARE_DB.batch(statements);
}

// ---------- The posts ----------

const viewersTarget = (config: DiscordConfigRow) => ({
	tournamentId: config.tournament_id,
	channelId: config.tournament_channel_id,
	roleId: config.stream_role_id,
});

const castersTarget = (config: DiscordConfigRow) => ({
	tournamentId: config.tournament_id,
	channelId: config.casters_channel_id,
	roleId: config.casters_role_id,
});

// One of the daily posts, sent now for an admin's click. It records no
// announcement and does not claim the day.
export async function sendDailyPostNow(
	env: TournamentEnv,
	botToken: string,
	config: DiscordConfigRow,
	kind: "upcoming" | "needs_casters",
	now: number,
): Promise<SendResult> {
	const { matches, slotLabels } = await loadPostInputs(
		env,
		config.tournament_id,
	);
	return kind === "upcoming"
		? sendPost(
				botToken,
				viewersTarget(config),
				upcomingPost(matches, slotLabels, now),
			)
		: sendPost(
				botToken,
				castersTarget(config),
				needsCastersPost(matches, slotLabels, now),
			);
}

async function postDaily(
	env: TournamentEnv,
	botToken: string,
	config: DiscordConfigRow,
	now: number,
): Promise<number> {
	const today = new Date(now).toISOString().slice(0, 10);
	const claim = await env.SHARE_DB.prepare(
		`UPDATE tournament_discord_config SET last_daily_on = ?
		 WHERE tournament_id = ? AND last_daily_on IS NOT ?`,
	)
		.bind(today, config.tournament_id, today)
		.run();
	if (claim.meta.changes === 0) return 0;

	const { matches, slotLabels } = await loadPostInputs(
		env,
		config.tournament_id,
	);
	const upcoming = await sendPost(
		botToken,
		viewersTarget(config),
		upcomingPost(matches, slotLabels, now),
		(lines) => recordAnnounced(env, "viewers", lines),
	);
	const casters = await sendPost(
		botToken,
		castersTarget(config),
		needsCastersPost(matches, slotLabels, now),
	);
	return upcoming.sent + casters.sent;
}

async function postNewParts(
	env: TournamentEnv,
	botToken: string,
	config: DiscordConfigRow,
	now: number,
): Promise<number> {
	const [{ matches, slotLabels }, castersTold, viewersTold] = await Promise.all(
		[
			loadPostInputs(env, config.tournament_id),
			loadAnnounced(env, config.tournament_id, "casters"),
			loadAnnounced(env, config.tournament_id, "viewers"),
		],
	);
	const upcoming = upcomingPartsAt(matches, now);

	const casters = await sendPost(
		botToken,
		castersTarget(config),
		sittingsPost(
			"Newly scheduled matches needing casters",
			upcoming.filter((s) => s.part.casters.length === 0 && !castersTold(s)),
			slotLabels,
			{ tagCasters: false },
		),
		(lines) => recordAnnounced(env, "casters", lines),
	);
	// Only what the next daily post is too late for. It lists the rest.
	const cutoff = nextDailyRun(now);
	const viewers = await sendPost(
		botToken,
		viewersTarget(config),
		sittingsPost(
			"Newly scheduled matches",
			upcoming.filter((s) => {
				const t = partInstant(s.part);
				return t != null && t < cutoff && !viewersTold(s);
			}),
			slotLabels,
			{ tagCasters: true },
		),
		(lines) => recordAnnounced(env, "viewers", lines),
	);
	return casters.sent + viewers.sent;
}

export interface DiscordPostsResult {
	tournaments: number;
	messages: number;
}

// Runs one job over every configured tournament that is under way. `now` is the
// cron's scheduled time, so a run that starts late lists the same sittings.
//
// One tournament's error does not stop the others. It is rethrown at the end,
// so the run shows as failed in the dashboard's cron history.
async function forEachTournament(
	env: DiscordPostsEnv,
	job: (
		env: TournamentEnv,
		botToken: string,
		config: DiscordConfigRow,
		now: number,
	) => Promise<number>,
	now: number,
): Promise<DiscordPostsResult> {
	const botToken = env.DISCORD_BOT_TOKEN;
	if (!botToken) return { tournaments: 0, messages: 0 };
	const configs =
		(
			await env.SHARE_DB.prepare(
				`SELECT c.* FROM tournament_discord_config c
				 JOIN tournaments t ON t.tournament_id = c.tournament_id
				 WHERE t.status IN ('swiss', 'championship')`,
			).all<DiscordConfigRow>()
		).results ?? [];
	let messages = 0;
	const errors: unknown[] = [];
	for (const config of configs) {
		try {
			messages += await job(env, botToken, config, now);
		} catch (err) {
			logError("discord_posts_tournament_failed", err, {
				tournament_id: config.tournament_id,
			});
			errors.push(err);
		}
	}
	if (errors.length > 0) throw errors[0];
	return { tournaments: configs.length, messages };
}

export function runDailyPosts(
	env: DiscordPostsEnv,
	now: number,
): Promise<DiscordPostsResult> {
	return forEachTournament(env, postDaily, now);
}

export function runNewPartPosts(
	env: DiscordPostsEnv,
	now: number,
): Promise<DiscordPostsResult> {
	return forEachTournament(env, postNewParts, now);
}
