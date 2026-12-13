// ffmpeg assembly for the walkthrough video: one clip per storyboard entry,
// with its captions drawn on, then the clips joined with crossfades into one
// H.264 MP4, with a music track under it when one is given. Each clip's first
// and last frame are also written out as stills, so a cut can be checked
// without watching the video.
//
// Every ffmpeg call that names a file runs with the work dir as its cwd and
// names its inputs relative to it. The repo path can hold spaces, and the
// caption font and text are named inside a filter string, where a space or a
// colon would need escaping. The video and the stills are written to
// absolute paths, outside any filter.

import { writeFile } from "node:fs/promises";
import path from "node:path";

import { CARD_FONT_700_BASE64 } from "../../cloud/src/generated/card-fonts";
import { TOOLTIP_SURFACE, TOOLTIP_TEXT } from "../../src/lib/config/charts";
import { runCaptured } from "../lib/shell";
import type { Take } from "./recorder";
import type { Transition } from "./storyboard";

export const VIDEO_SIZE = { width: 1920, height: 1080 };
const FPS = 30;

// Seconds each crossfade overlaps the two clips it joins.
const CROSSFADE_SECONDS = 0.5;

// Seconds a caption takes to fade in.
const CAPTION_FADE_SECONDS = 0.25;

const CAPTION_FONT = "inter-700.ttf";

// Seconds the music takes to fade in at the start and out at the end.
const MUSIC_FADE_IN_SECONDS = 1;
const MUSIC_FADE_OUT_SECONDS = 2.5;

// The music's loudness after normalising, so tracks mastered at different
// levels come out the same: integrated loudness in LUFS and true peak in
// dBTP.
const MUSIC_LOUDNESS = "I=-16:TP=-1.5";

// loudnorm upsamples to 192 kHz, which AAC does not take, so the music is
// resampled after it.
const MUSIC_SAMPLE_RATE = 48000;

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

// The music track under the video: its file (absolute), the second of the
// track the video starts at, and the track's length in seconds.
export interface Music {
	file: string;
	start: number;
	length: number;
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

async function encoderList(): Promise<string> {
	try {
		const { stdout } = await runCaptured("ffmpeg", [
			"-hide_banner",
			"-encoders",
		]);
		return stdout;
	} catch {
		throw new Error("ffmpeg is not on PATH.");
	}
}

function hasEncoder(list: string, name: string): boolean {
	return new RegExp(`\\s${name}\\s`).test(list);
}

// The H.264 encoder to use. Checked before anything is recorded, so a
// machine without one fails before the take rather than after.
export async function pickEncoder(): Promise<Encoder> {
	const list = await encoderList();
	const found = ENCODERS.find((e) => hasEncoder(list, e));
	if (!found) {
		throw new Error(
			`ffmpeg has no H.264 encoder: it needs one of ${ENCODERS.join(", ")}.`,
		);
	}
	return found;
}

// Checks for the AAC encoder the music track is encoded with, before
// anything is recorded, for the same reason as pickEncoder.
export async function requireAacEncoder(): Promise<void> {
	if (!hasEncoder(await encoderList(), "aac")) {
		throw new Error("ffmpeg has no AAC encoder (aac), which --music needs.");
	}
}

// What ffprobe reads of `file`: its length in seconds and how many audio
// streams it holds. A relative `file` is named from `cwd`.
async function probe(
	file: string,
	cwd?: string,
): Promise<{ seconds: number; audioStreams: number }> {
	const { code, stdout, stderr } = await runCaptured(
		"ffprobe",
		[
			"-v",
			"error",
			"-show_entries",
			"stream=codec_type:format=duration",
			"-of",
			"json",
			file,
		],
		{ cwd },
	);
	if (code !== 0) {
		throw new Error(`ffprobe failed on ${file}: ${stderr.trim()}`);
	}
	const out = JSON.parse(stdout) as {
		streams?: { codec_type?: string }[];
		format?: { duration?: string };
	};
	const seconds = Number(out.format?.duration);
	if (!Number.isFinite(seconds)) {
		throw new Error(`ffprobe read no duration for ${file}.`);
	}
	const streams = out.streams ?? [];
	return {
		seconds,
		audioStreams: streams.filter((s) => s.codec_type === "audio").length,
	};
}

// The length in seconds of the music track at `file` (absolute). Read before
// anything is recorded, so a file ffprobe cannot read, or one with no audio,
// fails before the take.
export async function musicLength(file: string): Promise<number> {
	const { seconds, audioStreams } = await probe(file);
	if (audioStreams === 0) throw new Error(`${file} has no audio stream.`);
	return seconds;
}

// Checks that ffprobe is on PATH, before anything is recorded, for the same
// reason as pickEncoder. Without --music, the join is the first step that
// runs ffprobe. With --music, musicLength runs it earlier, and main runs this
// check before musicLength.
export async function requireFfprobe(): Promise<void> {
	try {
		await runCaptured("ffprobe", ["-version"]);
	} catch {
		throw new Error("ffprobe is not on PATH.");
	}
}

function encoderArgs(encoder: Encoder, final: boolean): string[] {
	if (encoder === "libx264") {
		return final
			? ["-c:v", "libx264", "-preset", "slow", "-crf", "18"]
			: ["-c:v", "libx264", "-preset", "veryfast", "-crf", "12"];
	}
	return ["-c:v", "libopenh264", "-b:v", final ? "10M" : "24M"];
}

// The bold Inter instance the share cards are drawn with, written out for
// the captions' drawtext, which needs a font file.
export async function writeCaptionFont(workDir: string): Promise<void> {
	await writeFile(
		path.join(workDir, CAPTION_FONT),
		Buffer.from(CARD_FONT_700_BASE64, "base64"),
	);
}

// drawtext reads colours as 0xRRGGBB.
function ffColor(hex: string): string {
	return `0x${hex.replace("#", "")}`;
}

// One caption's drawtext filter, shown from `from` to `to` seconds into the
// clip. The text is read from a file, with expansion off, so no character in
// it needs escaping.
function captionFilter(textFile: string, from: number, to: number): string {
	const a = from.toFixed(3);
	const b = to.toFixed(3);
	const parts = [
		`fontfile=${CAPTION_FONT}`,
		`textfile=${textFile}`,
		"expansion=none",
		"fontsize=40",
		`fontcolor=${ffColor(TOOLTIP_TEXT)}`,
		"x=(w-text_w)/2",
		"y=h-text_h-84",
		"box=1",
		`boxcolor=${ffColor(TOOLTIP_SURFACE)}@0.85`,
		"boxborderw=22",
		`enable='between(t,${a},${b})'`,
		`alpha='min(1,(t-${a})/${CAPTION_FADE_SECONDS})'`,
	];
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
	// so the frames are converted.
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
			captionFilter(
				textFile,
				c.at / speed,
				(take.captions[i + 1]?.at ?? take.end) / speed,
			),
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

// A title or end card's clip: its image (absolute), held for `seconds`.
export async function renderCard(
	workDir: string,
	id: string,
	image: string,
	seconds: number,
	encoder: Encoder,
): Promise<string> {
	const file = `${id}.mp4`;
	await ffmpeg(workDir, [
		"-loop",
		"1",
		"-framerate",
		String(FPS),
		"-t",
		String(seconds),
		"-i",
		path.relative(workDir, image),
		"-vf",
		`scale=${VIDEO_SIZE.width}:${VIDEO_SIZE.height}:out_range=tv,format=yuv420p`,
		...encoderArgs(encoder, false),
		"-an",
		file,
	]);
	return file;
}

// The music's filter chain, from input `input` to [a]: the track from its
// start point, cut to the video's length, faded in and out, normalised, and
// padded with silence to the video's length when it ends first.
function musicFilter(input: number, music: Music, videoLength: number): string {
	const length = Math.min(music.length - music.start, videoLength);
	const fadeOutAt = Math.max(0, length - MUSIC_FADE_OUT_SECONDS);
	return [
		`[${input}:a]asetpts=PTS-STARTPTS`,
		`atrim=end=${length.toFixed(3)}`,
		`afade=t=in:d=${MUSIC_FADE_IN_SECONDS}`,
		`afade=t=out:st=${fadeOutAt.toFixed(3)}:d=${MUSIC_FADE_OUT_SECONDS}`,
		`loudnorm=${MUSIC_LOUDNESS}`,
		`aresample=${MUSIC_SAMPLE_RATE}`,
		`apad=whole_dur=${videoLength.toFixed(3)}[a]`,
	].join(",");
}

// Joins the clips in order, each crossfading into the next, and encodes the
// result as an H.264 MP4 at `outFile` (absolute), with `music` as its AAC
// sound track when it is given. Returns its length in seconds.
export async function join(
	workDir: string,
	clips: Clip[],
	outFile: string,
	encoder: Encoder,
	music: Music | undefined,
): Promise<number> {
	const lengths: number[] = [];
	for (const c of clips) lengths.push((await probe(c.file, workDir)).seconds);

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

	const inputs = clips.flatMap((c) => ["-i", c.file]);
	let audio = ["-an"];
	if (music != null) {
		inputs.push(
			"-ss",
			music.start.toFixed(3),
			"-i",
			path.relative(workDir, music.file),
		);
		graph.push(musicFilter(clips.length, music, total));
		audio = ["-map", "[a]", "-c:a", "aac", "-b:a", "192k"];
	}

	await ffmpeg(workDir, [
		...inputs,
		"-filter_complex",
		graph.join(";"),
		"-map",
		`[${last}]`,
		...encoderArgs(encoder, true),
		"-pix_fmt",
		"yuv420p",
		...audio,
		"-movflags",
		"+faststart",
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
