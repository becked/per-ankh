// Frame capture and pointer movement for the walkthrough video
// (`./per-ankh walkthrough`).
//
// Frames come from CDP `Page.startScreencast`, the fastest of the capture
// paths measured on issue #439. Chromium only sends a frame when the page
// repaints, so a take is a list of frames with the time each arrived. The
// assembly holds each frame until the next one.
//
// No capture path draws the mouse cursor, so the page draws its own: an init
// script adds an arrow that follows `mousemove`. The pointer then moves in
// eased steps rather than jumping, as Playwright's own clicks do.

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as sleep } from "node:timers/promises";
import type { CDPSession, Locator, Page } from "playwright";

// A string rather than a function: tsx compiles functions with esbuild's
// name-keeping helper, which is not defined in the page.
//
// The arrow's tip is at (3, 2) in its box, so the box is offset by that much
// to put the tip on the pointer. Appended to <html> rather than <body>, which
// is the app's to render.
export const CURSOR_SCRIPT = `(() => {
	let el = null;
	const ensure = () => {
		if (el) return el;
		el = document.createElement("div");
		el.setAttribute("aria-hidden", "true");
		el.style.cssText = [
			"position: fixed",
			"left: 0",
			"top: 0",
			"width: 28px",
			"height: 28px",
			"margin: -2px 0 0 -3px",
			"pointer-events: none",
			"z-index: 2147483647",
			"display: none",
			"transform-origin: 3px 2px",
			"transition: transform 90ms ease-out",
		].join(";");
		el.innerHTML =
			'<svg width="28" height="28" viewBox="0 0 28 28">' +
			'<path d="M3 2 L3 22 L8.5 17 L12 25 L15.5 23.5 L12 15.8 L19.5 15.8 Z" ' +
			'fill="white" stroke="black" stroke-width="1.5" stroke-linejoin="round"/>' +
			"</svg>";
		document.documentElement.appendChild(el);
		return el;
	};
	const place = (x, y) => {
		const c = ensure();
		c.style.display = "block";
		c.style.left = x + "px";
		c.style.top = y + "px";
	};
	window.addEventListener("mousemove", (e) => place(e.clientX, e.clientY), true);
	window.addEventListener("mousedown", () => { ensure().style.transform = "scale(0.8)"; }, true);
	window.addEventListener("mouseup", () => { ensure().style.transform = "scale(1)"; }, true);
	window.__walkthroughCursor = place;
})();`;

// The interval between pointer steps, in ms: one step per 60 Hz frame.
const STEP_MS = 16;

function easeInOutCubic(t: number): number {
	return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
}

// The mouse, moved the way a person moves it. It tracks its own position,
// because Playwright does not expose the mouse's.
export class Pointer {
	private x: number;
	private y: number;

	constructor(
		private readonly page: Page,
		start: { x: number; y: number },
	) {
		this.x = start.x;
		this.y = start.y;
	}

	// Draws the cursor where the pointer is. A navigation replaces the page,
	// and the new page has no cursor until the mouse moves. A Playwright click
	// also moves the mouse, so this puts it back.
	async place(): Promise<void> {
		await this.page.mouse.move(this.x, this.y);
		await this.page.evaluate(
			([x, y]) =>
				(
					window as unknown as {
						__walkthroughCursor?: (x: number, y: number) => void;
					}
				).__walkthroughCursor?.(x, y),
			[this.x, this.y],
		);
	}

	async moveTo(x: number, y: number, ms = 700): Promise<void> {
		const fromX = this.x;
		const fromY = this.y;
		const start = performance.now();
		for (;;) {
			const t = Math.min(1, (performance.now() - start) / ms);
			const e = easeInOutCubic(t);
			this.x = fromX + (x - fromX) * e;
			this.y = fromY + (y - fromY) * e;
			await this.page.mouse.move(this.x, this.y);
			if (t >= 1) return;
			await sleep(STEP_MS);
		}
	}

	// Moves onto a point of the target's box. `at` is that point as fractions
	// of the box, the centre by default.
	async moveOnto(
		target: Locator,
		ms = 700,
		at: { x: number; y: number } = { x: 0.5, y: 0.5 },
	): Promise<void> {
		const box = await target.boundingBox();
		if (!box) throw new Error(`No box for ${target.toString()}`);
		await this.moveTo(box.x + box.width * at.x, box.y + box.height * at.y, ms);
	}

	async click(target: Locator, ms = 700): Promise<void> {
		await this.moveOnto(target, ms);
		await this.page.mouse.down();
		await sleep(90);
		await this.page.mouse.up();
	}
}

// One caption, from `at` seconds into its take until the next one starts.
export interface Caption {
	text: string;
	at: number;
}

// One recorded shot. Frame times and the end are seconds from the start.
export interface Take {
	dir: string;
	frames: { file: string; at: number }[];
	end: number;
	captions: Caption[];
}

export class Recorder {
	private t0 = 0;
	private dir = "";
	private frames: { file: string; at: number }[] = [];
	private captions: Caption[] = [];
	private writes: Promise<void>[] = [];
	private recording = false;

	private constructor(private readonly cdp: CDPSession) {
		cdp.on("Page.screencastFrame", (e) => {
			// Acked first: Chromium sends the next frame only after the ack.
			void cdp
				.send("Page.screencastFrameAck", { sessionId: e.sessionId })
				.catch(() => {});
			if (!this.recording) return;
			const at = (performance.now() - this.t0) / 1000;
			const file = `${String(this.frames.length + 1).padStart(6, "0")}.jpg`;
			this.frames.push({ file, at });
			this.writes.push(
				writeFile(path.join(this.dir, file), Buffer.from(e.data, "base64")),
			);
		});
	}

	static async attach(page: Page): Promise<Recorder> {
		return new Recorder(await page.context().newCDPSession(page));
	}

	// Starts a take whose frames are written into `dir`.
	async start(dir: string, size: { width: number; height: number }) {
		await mkdir(dir, { recursive: true });
		this.dir = dir;
		this.frames = [];
		this.captions = [];
		this.writes = [];
		this.t0 = performance.now();
		this.recording = true;
		await this.cdp.send("Page.startScreencast", {
			format: "jpeg",
			quality: 90,
			maxWidth: size.width,
			maxHeight: size.height,
			everyNthFrame: 1,
		});
	}

	caption(text: string): void {
		this.captions.push({ text, at: (performance.now() - this.t0) / 1000 });
	}

	async stop(): Promise<Take> {
		const end = (performance.now() - this.t0) / 1000;
		this.recording = false;
		await this.cdp.send("Page.stopScreencast");
		await Promise.all(this.writes);
		if (this.frames.length === 0) {
			throw new Error("The screencast sent no frames.");
		}
		return {
			dir: this.dir,
			frames: this.frames,
			end,
			captions: this.captions,
		};
	}
}
