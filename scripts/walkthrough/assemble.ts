// ffmpeg assembly for the walkthrough video: one clip per storyboard entry,
// with its captions drawn on, then the clips joined with crossfades into one
// H.264 MP4. Each clip's first and last frame are also written out as stills,
// so a cut can be checked without watching the video.
//
// Every ffmpeg call runs with the work dir as its cwd and names files
// relative to it. The repo path can hold spaces, and a filter argument names
// files inside the filter string, where a space or a colon would need
// escaping.

import { writeFile } from "node:fs/promises";
import path from "node:path";

import {
	CARD_FONT_400_BASE64,
	CARD_FONT_700_BASE64,
} from "../../cloud/src/generated/card-fonts";
import { TOOLTIP_SURFACE, TOOLTIP_TEXT } from "../../src/lib/config/charts";
import { PAGE_BACKGROUND } from "../../src/lib/config/theme";
import { runCaptured } from "../lib/shell";
import type { Take } from "./recorder";
import type { Card, Transition } from "./storyboard";

export const VIDEO_SIZE = { width: 1920, height: 1080 };
const FPS = 30;

// Seconds each crossfade overlaps the two clips it joins.
const CROSSFADE_SECONDS = 0.5;

// Seconds a caption takes to fade in.
const CAPTION_FADE_SECONDS = 0.25;

const FONT_REGULAR = "inter-400.ttf";
const FONT_BOLD = "inter-700.ttf";

// The H.264 encoders this accepts, best first. Fedora's ffmpeg-free has no
// libx264 and encodes H.264 with libopenh264.
type Encoder = "libx264" | "libopenh264";
const ENCODERS: Encoder[] = ["libx264", "libopenh264"];

// A clip the join takes, with the transition into it. The first clip has
// none.
export interface Clip {
	id: string;
	file: string;
	transition?: Transition;
}

async function ffmpeg(cwd: string, args: string[]): Promise<void> {
	const { code, stderr } = await runCaptured(
		"ffmpeg",
		["-hide_banner", "-loglevel", "error", "-y", ...args],
		{ cwd },
	);
	if (code !== 0) {
		throw new Error(`ffmpeg failed (exit ${code}):\n${stderr.trim()}`);
	}
}

// The H.264 encoder to use. Checked before anything is recorded, so a
// machine without one fails before the take rather than after.
export async function pickEncoder(): Promise<Encoder> {
	let stdout: string;
	try {
		({ stdout } = await runCaptured("ffmpeg", ["-hide_banner", "-encoders"]));
	} catch {
		throw new Error("ffmpeg is not on PATH.");
	}
	const found = ENCODERS.find((e) => new RegExp(`\\s${e}\\s`).test(stdout));
	if (!found) {
		throw new Error(
			`ffmpeg has no H.264 encoder: it needs one of ${ENCODERS.join(", ")}.`,
		);
	}
	return found;
}

function encoderArgs(encoder: Encoder, final: boolean): string[] {
	if (encoder === "libx264") {
		return final
			? ["-c:v", "libx264", "-preset", "slow", "-crf", "18"]
			: ["-c:v", "libx264", "-preset", "veryfast", "-crf", "12"];
	}
	return ["-c:v", "libopenh264", "-b:v", final ? "10M" : "24M"];
}

// The Inter instances the share cards are drawn with, written out for
// drawtext, which needs a font file.
export async function writeFonts(workDir: string): Promise<void> {
	await writeFile(
		path.join(workDir, FONT_REGULAR),
		Buffer.from(CARD_FONT_400_BASE64, "base64"),
	);
	await writeFile(
		path.join(workDir, FONT_BOLD),
		Buffer.from(CARD_FONT_700_BASE64, "base64"),
	);
}

// drawtext reads colours as 0xRRGGBB.
function ffColor(hex: string): string {
	return `0x${hex.replace("#", "")}`;
}

interface TextSpec {
	textFile: string;
	font: string;
	size: number;
	color: string;
	y: string;
	box?: boolean;
	from?: number;
	to?: number;
}

// One drawtext filter. The text is read from a file, with expansion off, so
// no character in it needs escaping.
function drawtext(spec: TextSpec): string {
	const parts = [
		`fontfile=${spec.font}`,
		`textfile=${spec.textFile}`,
		"expansion=none",
		`fontsize=${spec.size}`,
		`fontcolor=${ffColor(spec.color)}`,
		"x=(w-text_w)/2",
		`y=${spec.y}`,
	];
	if (spec.box) {
		parts.push("box=1", `boxcolor=${ffColor(TOOLTIP_SURFACE)}@0.85`);
		parts.push("boxborderw=22");
	}
	if (spec.from != null) {
		const from = spec.from.toFixed(3);
		const to = (spec.to ?? 1e6).toFixed(3);
		parts.push(`enable='between(t,${from},${to})'`);
		parts.push(`alpha='min(1,(t-${from})/${CAPTION_FADE_SECONDS})'`);
	}
	return `drawtext=${parts.join(":")}`;
}

// A recorded shot's clip. The concat list holds each frame until the next
// one arrived, and the last until the take ended; the first is held from the
// take's start. `fit` caps the clip's length by playing it faster.
export async function renderShot(
	workDir: string,
	id: string,
	take: Take,
	fit: number | undefined,
	encoder: Encoder,
): Promise<{ file: string; speed: number }> {
	const dir = path.relative(workDir, take.dir);
	const lines: string[] = [];
	take.frames.forEach((f, i) => {
		const next = take.frames[i + 1]?.at ?? take.end;
		const from = i === 0 ? 0 : f.at;
		lines.push(`file '${f.file}'`, `duration ${(next - from).toFixed(4)}`);
	});
	// The concat demuxer drops the last entry's duration unless the file is
	// listed once more after it.
	lines.push(`file '${take.frames[take.frames.length - 1].file}'`);
	await writeFile(path.join(take.dir, "frames.txt"), lines.join("\n") + "\n");

	const speed = fit != null && take.end > fit ? take.end / fit : 1;
	const length = take.end / speed;
	// The screencast's JPEGs are full range. Players expect H.264 in TV range,
	// and the cards are drawn in it, so the frames are converted.
	const filters = [
		`setpts=PTS/${speed.toFixed(4)}`,
		`fps=${FPS}`,
		`scale=${VIDEO_SIZE.width}:${VIDEO_SIZE.height}:in_range=pc:out_range=tv`,
		"format=yuv420p",
	];
	for (const [i, c] of take.captions.entries()) {
		const textFile = `${dir}/caption-${i + 1}.txt`;
		await writeFile(path.join(workDir, textFile), c.text);
		filters.push(
			drawtext({
				textFile,
				font: FONT_BOLD,
				size: 40,
				color: TOOLTIP_TEXT,
				y: "h-text_h-84",
				box: true,
				from: c.at / speed,
				to: (take.captions[i + 1]?.at ?? take.end) / speed,
			}),
		);
	}
	const file = `${id}.mp4`;
	await ffmpeg(workDir, [
		"-f",
		"concat",
		"-safe",
		"0",
		"-i",
		`${dir}/frames.txt`,
		"-vf",
		filters.join(","),
		"-t",
		length.toFixed(3),
		...encoderArgs(encoder, false),
		"-an",
		file,
	]);
	return { file, speed };
}

// A title or end card on the page background.
export async function renderCard(
	workDir: string,
	card: Card,
	encoder: Encoder,
): Promise<string> {
	const titleFile = `${card.id}-title.txt`;
	await writeFile(path.join(workDir, titleFile), card.title);
	const filters = [
		"format=yuv420p",
		drawtext({
			textFile: titleFile,
			font: FONT_BOLD,
			size: 112,
			color: TOOLTIP_TEXT,
			y: card.subtitle ? "(h/2)-text_h-12" : "(h-text_h)/2",
		}),
	];
	if (card.subtitle) {
		const subtitleFile = `${card.id}-subtitle.txt`;
		await writeFile(path.join(workDir, subtitleFile), card.subtitle);
		filters.push(
			drawtext({
				textFile: subtitleFile,
				font: FONT_REGULAR,
				size: 44,
				color: TOOLTIP_TEXT,
				y: "(h/2)+28",
			}),
		);
	}
	const file = `${card.id}.mp4`;
	const size = `${VIDEO_SIZE.width}x${VIDEO_SIZE.height}`;
	await ffmpeg(workDir, [
		"-f",
		"lavfi",
		"-i",
		`color=c=${ffColor(PAGE_BACKGROUND)}:s=${size}:r=${FPS}:d=${card.seconds}`,
		"-vf",
		filters.join(","),
		...encoderArgs(encoder, false),
		"-an",
		file,
	]);
	return file;
}

async function duration(workDir: string, file: string): Promise<number> {
	const { code, stdout, stderr } = await runCaptured(
		"ffprobe",
		[
			"-v",
			"error",
			"-show_entries",
			"format=duration",
			"-of",
			"default=noprint_wrappers=1:nokey=1",
			file,
		],
		{ cwd: workDir },
	);
	const seconds = Number(stdout.trim());
	if (code !== 0 || !Number.isFinite(seconds)) {
		throw new Error(`ffprobe failed on ${file}: ${stderr.trim()}`);
	}
	return seconds;
}

// Joins the clips in order, each crossfading into the next, and encodes the
// result as an H.264 MP4 at `outFile` (absolute). Returns its length in
// seconds.
export async function join(
	workDir: string,
	clips: Clip[],
	outFile: string,
	encoder: Encoder,
): Promise<number> {
	const lengths: number[] = [];
	for (const c of clips) lengths.push(await duration(workDir, c.file));

	const graph: string[] = clips.map(
		(_, i) => `[${i}:v]settb=AVTB,fps=${FPS},format=yuv420p[v${i}]`,
	);
	let last = "v0";
	let total = lengths[0];
	for (let i = 1; i < clips.length; i++) {
		const transition = clips[i].transition;
		if (transition == null) {
			throw new Error(`${clips[i].id} has no transition into it.`);
		}
		const offset = total - CROSSFADE_SECONDS;
		const out = `x${i}`;
		graph.push(
			`[${last}][v${i}]xfade=transition=${transition}` +
				`:duration=${CROSSFADE_SECONDS}:offset=${offset.toFixed(3)}[${out}]`,
		);
		last = out;
		total += lengths[i] - CROSSFADE_SECONDS;
	}

	await ffmpeg(workDir, [
		...clips.flatMap((c) => ["-i", c.file]),
		"-filter_complex",
		graph.join(";"),
		"-map",
		`[${last}]`,
		...encoderArgs(encoder, true),
		"-pix_fmt",
		"yuv420p",
		"-movflags",
		"+faststart",
		"-an",
		outFile,
	]);
	return total;
}

// The clip's first and last frame, as `<stem>-first.jpg` and
// `<stem>-last.jpg` in `stillsDir` (absolute).
export async function writeStills(
	workDir: string,
	clip: string,
	stillsDir: string,
	stem: string,
): Promise<void> {
	const first = path.join(stillsDir, `${stem}-first.jpg`);
	const last = path.join(stillsDir, `${stem}-last.jpg`);
	await ffmpeg(workDir, ["-i", clip, "-frames:v", "1", "-q:v", "3", first]);
	// Every frame of the clip's last second overwrites the one before, so the
	// file left is the last frame.
	await ffmpeg(workDir, [
		"-sseof",
		"-1",
		"-i",
		clip,
		"-update",
		"1",
		"-q:v",
		"3",
		last,
	]);
}
