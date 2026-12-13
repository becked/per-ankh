// `./per-ankh walkthrough` — record a short walkthrough video of the app
// from the storyboard in ./storyboard.ts, against the running dev server, and
// assemble it with ffmpeg into walkthrough/per-ankh-walkthrough.mp4, with a
// music track under it when --music names one. The title and end cards are
// drawn on a page of the app and screenshotted, so they use its CSS
// (./cards.ts). The first and last frame of every clip go to
// walkthrough/stills/.
//
// The video is recorded signed in as the site owner, the local
// ADMIN_DISCORD_ID user, and shows the owner's own games: by default the
// longest duel they played that has a stored turning-point summary and whose
// blob is in local R2. A duel is two players, both human. Opening a game with
// no summary, signed in, would start an attempt, which writes to local D1 and
// calls Workers AI. The stats shot asks Explore a question: the first time
// on a day, that calls Workers AI and writes a usage row to local D1, and
// the ask's answer cache in local KV answers it for the rest of the day. The
// upload shot picks saves of the owner's games from local R2 and stops at
// the nation picker, so a run adds no game. The
// tournament shot shows the local tournament past its Swiss rounds with the
// most matches that link a game.
//
// The session is minted in local KV the way `./per-ankh ux-review` mints its
// own, and deleted on exit.
//
// Requirements:
//   1. The local dev server is up (`./per-ankh dev` — http://localhost:1420).
//   2. ffmpeg and ffprobe on PATH, with libx264 or libopenh264, and with
//      aac for --music.
//   3. Local D1 holds the site owner, a duel of theirs with a stored
//      turning-point summary whose blob is in local R2, and a tournament in
//      its championship or complete with a match that links a game.

import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { chromium } from "playwright";

import { setTarget } from "../admin/wrangler";
import { flagNonEmptyString, flagString, parseFlags } from "../lib/cli";
import { info, ok } from "../lib/format";
import {
	deleteLocalSession,
	lookupAdminUserId,
	lookupAuthUser,
	mintLocalSession,
	sessionCookie,
} from "../ux-review/discover";
import {
	type Clip,
	join,
	type Music,
	musicLength,
	pickEncoder,
	renderCard,
	requireAacEncoder,
	requireFfprobe,
	renderShot,
	VIDEO_SIZE,
	writeCaptionFont,
	writeStills,
} from "./assemble";
import { drawCards } from "./cards";
import {
	discoverOwnGame,
	fetchSaves,
	lookupGame,
	lookupTournament,
	ownDuels,
} from "./discover";
import { CURSOR_SCRIPT, Pointer, Recorder, type Take } from "./recorder";
import {
	type Card,
	type ShotContext,
	STORYBOARD,
	UPLOAD_FILE_COUNT,
	type WalkthroughSubject,
} from "./storyboard";

const DEFAULT_BASE_URL = "http://localhost:1420";

// Resolved against the cwd, which is the repo root, as ux-review's output
// is. Git ignores the directory.
const OUT_DIR = path.resolve("walkthrough");
const VIDEO_FILE = path.join(OUT_DIR, "per-ankh-walkthrough.mp4");
const STILLS_DIR = path.join(OUT_DIR, "stills");
// Takes, downloaded saves and clips. Removed after a run that succeeds; left
// in place by one that fails.
const WORK_DIR = path.join(OUT_DIR, "work");

const KNOWN_FLAGS = new Set([
	"base-url",
	"game-id",
	"tournament",
	"music",
	"music-start",
	"help",
]);

function printHelp(): void {
	process.stdout.write(
		[
			"per-ankh walkthrough — record the walkthrough video into walkthrough/",
			"",
			"Usage:",
			"  ./per-ankh walkthrough [--base-url URL] [--game-id ID]",
			"                         [--tournament SLUG]",
			"                         [--music FILE [--music-start SECONDS]]",
			"",
			"Records each shot of scripts/walkthrough/storyboard.ts in headless",
			"Chromium at 1920x1080, signed in as the local site owner, and joins",
			"the clips into walkthrough/per-ankh-walkthrough.mp4. The first and",
			"last frame of each clip go to walkthrough/stills/.",
			"Reads local D1/R2/KV only (wrangler --local); never touches production.",
			"The Explore question calls Workers AI the first time it is asked on a",
			"day.",
			"",
			"Flags:",
			"  --base-url URL      Dev server origin (default: " +
				DEFAULT_BASE_URL +
				")",
			"  --game-id ID        Pin the game the shots walk. It needs to be a",
			"                      duel (two players, both human) with a stored",
			"                      turning-point summary. (default: the owner's",
			"                      longest such duel whose blob is in local R2)",
			"  --tournament SLUG   Pin the tournament shot. It needs to be in its",
			"                      championship or complete. (default: the one",
			"                      with the most matches that link a game)",
			"  --music FILE        Put this audio file under the video, faded in",
			"                      and out and normalised in loudness. A track",
			"                      that ends before the video does leaves the rest",
			"                      silent.",
			"  --music-start SECONDS",
			"                      The second of the track the video starts at",
			"                      (default: 0)",
			"  --help              Show this help",
			"",
			"Preconditions:",
			"  - `./per-ankh dev` is running (Worker :8787 + SvelteKit :1420)",
			"  - ffmpeg and ffprobe on PATH, with libx264 or libopenh264, and",
			"    with aac for --music",
			"  - cloud/.dev.vars sets ADMIN_DISCORD_ID, and local D1 has that user",
			"",
		].join("\n"),
	);
}

export async function main(argv: string[]): Promise<void> {
	const { positional, flags } = parseFlags(argv);
	if (flags.help === true) {
		printHelp();
		return;
	}
	for (const name of Object.keys(flags)) {
		if (!KNOWN_FLAGS.has(name)) throw new Error(`Unknown flag: --${name}`);
	}
	if (positional.length > 0) {
		throw new Error(`Unexpected argument: ${positional[0]}`);
	}
	const baseUrl = flagString(flags, "base-url") ?? DEFAULT_BASE_URL;
	const gameIdArg = flagString(flags, "game-id");
	const tournamentArg = flagString(flags, "tournament");
	const musicArg = flagNonEmptyString(flags, "music", "an audio file");
	const musicStartArg = flagNonEmptyString(
		flags,
		"music-start",
		"a number of seconds",
	);
	if (musicStartArg != null && musicArg == null) {
		throw new Error("--music-start needs --music.");
	}
	const musicStart = musicStartArg == null ? 0 : Number(musicStartArg);
	if (!Number.isFinite(musicStart) || musicStart < 0) {
		throw new Error("--music-start takes a number of seconds, 0 or more.");
	}

	const encoder = await pickEncoder();
	await requireFfprobe();
	let music: Music | undefined;
	if (musicArg != null) {
		await requireAacEncoder();
		const file = path.resolve(musicArg);
		const length = await musicLength(file);
		if (musicStart >= length) {
			throw new Error(
				`--music-start ${musicStart} is past the end of the track ` +
					`(${length.toFixed(1)} s).`,
			);
		}
		music = { file, start: musicStart, length };
	}

	// The admin wrangler wrapper defaults to prod, so pin the target before
	// the first query.
	setTarget("local");

	const ownerId = await lookupAdminUserId();
	if (ownerId == null) {
		throw new Error(
			"No local site owner: cloud/.dev.vars needs ADMIN_DISCORD_ID, and " +
				"local D1 a user with that discord_id.",
		);
	}

	await rm(WORK_DIR, { recursive: true, force: true });
	const uploadsDir = path.join(WORK_DIR, "uploads");
	await mkdir(uploadsDir, { recursive: true });

	info("Finding the owner's game and the tournament");
	const duels = await ownDuels(ownerId);
	const tournament = await lookupTournament(tournamentArg);
	const game = gameIdArg
		? await lookupGame(gameIdArg)
		: await discoverOwnGame(duels);
	const uploadFiles = await fetchSaves(
		[game, ...duels.filter((d) => d.game_id !== game.game_id)],
		uploadsDir,
		UPLOAD_FILE_COUNT,
	);
	if (uploadFiles.length === 0) {
		throw new Error("No save of the owner's games is in local R2.");
	}
	info(
		`game_id=${game.game_id} (${game.total_turns} turns)  ` +
			`tournament=${tournament.slug}  saves=${uploadFiles.length}`,
	);
	const subject: WalkthroughSubject = {
		gameId: game.game_id,
		totalTurns: game.total_turns,
		tournamentSlug: tournament.slug,
		tournamentName: tournament.name,
		uploadFiles,
	};

	const { discordUsername } = await lookupAuthUser(ownerId);
	const takes = new Map<string, Take>();
	let cardImages: Map<string, string>;
	// Launched before the session is minted, so a browser that fails to
	// launch leaves no session in local KV.
	const browser = await chromium.launch({ headless: true });
	const token = await mintLocalSession(ownerId, discordUsername);
	try {
		const context = await browser.newContext({
			viewport: VIDEO_SIZE,
			deviceScaleFactor: 1,
		});
		await context.addCookies([sessionCookie(token, baseUrl)]);
		info("Drawing the cards");
		cardImages = await drawCards(
			context,
			baseUrl,
			STORYBOARD.filter((e): e is Card => e.kind === "card"),
			path.join(WORK_DIR, "cards"),
		);
		const page = await context.newPage();
		await page.addInitScript(CURSOR_SCRIPT);
		const recorder = await Recorder.attach(page);
		const ctx: ShotContext = {
			page,
			baseUrl,
			pointer: new Pointer(page, {
				x: VIDEO_SIZE.width / 2,
				y: VIDEO_SIZE.height / 2,
			}),
			subject,
			caption: (text) => recorder.caption(text),
		};
		for (const entry of STORYBOARD) {
			if (entry.kind !== "shot") continue;
			info(`[${entry.id}] recording`);
			try {
				await entry.prepare(ctx);
				await recorder.start(
					path.join(WORK_DIR, "takes", entry.id),
					VIDEO_SIZE,
				);
				await entry.perform(ctx);
				takes.set(entry.id, await recorder.stop());
			} catch (e: unknown) {
				const msg = e instanceof Error ? e.message : String(e);
				throw new Error(`Shot ${entry.id} failed: ${msg}`);
			}
		}
	} finally {
		await browser.close();
		await deleteLocalSession(token);
	}

	info("Assembling");
	await writeCaptionFont(WORK_DIR);
	const clips: Clip[] = [];
	for (const entry of STORYBOARD) {
		if (entry.kind === "card") {
			const image = cardImages.get(entry.id);
			if (!image) throw new Error(`No image for ${entry.id}.`);
			const file = await renderCard(
				WORK_DIR,
				entry.id,
				image,
				entry.seconds,
				encoder,
			);
			clips.push({ id: entry.id, file, transition: entry.transition });
			continue;
		}
		const take = takes.get(entry.id);
		if (!take) throw new Error(`No take for ${entry.id}.`);
		const { file, speed } = await renderShot(
			WORK_DIR,
			entry.id,
			take,
			entry.fit,
			encoder,
		);
		info(
			`[${entry.id}] ${take.end.toFixed(1)} s recorded` +
				(speed > 1 ? `, played at ${speed.toFixed(2)}x` : ""),
		);
		clips.push({ id: entry.id, file, transition: entry.transition });
	}
	const seconds = await join(WORK_DIR, clips, VIDEO_FILE, encoder, music);
	if (music != null && music.length - music.start < seconds) {
		info(
			`The music ends ${(music.length - music.start).toFixed(1)} s in; ` +
				`the rest of the video is silent.`,
		);
	}

	await rm(STILLS_DIR, { recursive: true, force: true });
	await mkdir(STILLS_DIR, { recursive: true });
	for (const [i, clip] of clips.entries()) {
		const stem = `${String(i + 1).padStart(2, "0")}-${clip.id}`;
		await writeStills(WORK_DIR, clip.file, STILLS_DIR, stem);
	}
	await rm(WORK_DIR, { recursive: true, force: true });

	const rel = (p: string) => path.relative(process.cwd(), p);
	ok(
		`Wrote ${rel(VIDEO_FILE)} (${seconds.toFixed(1)} s) and ` +
			`${clips.length * 2} stills in ${rel(STILLS_DIR)}/.`,
	);
}
