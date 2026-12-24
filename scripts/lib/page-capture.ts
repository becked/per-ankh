// Playwright capture primitives shared by the commands that drive the app in
// a browser. Each settles the page after a navigation, and some then encode
// it, so the waits and the JPEG quality live here rather than drifting apart
// in each command.

import sharp from "sharp";
import { devices, type BrowserContextOptions, type Page } from "playwright";

// A viewport a capture pass is replayed at. `id` is the filename suffix and
// the manifest key; `label` is what a viewer shows. `phone` marks a phone's
// viewport, whose browser context (contextOptions) adds PHONE_CONTEXT.
export interface Breakpoint {
	id: string;
	label: string;
	width: number;
	height: number;
	phone?: boolean;
}

// What a phone's browser context adds to its viewport. The server picks the
// phone layout from the User-Agent (src/lib/ui/phone-request.ts). Without a
// phone's, it renders the desktop layout and the client swaps in the phone
// layout on hydration, under a capture that has already started. The
// User-Agent is Chrome on Android's, because the browser is Chromium.
const PHONE_CONTEXT: BrowserContextOptions = {
	userAgent: devices["Pixel 7"].userAgent,
	isMobile: true,
	hasTouch: true,
};

// The options of the browser context a capture at `bp` runs in.
export function contextOptions(bp: Breakpoint): BrowserContextOptions {
	return {
		viewport: { width: bp.width, height: bp.height },
		deviceScaleFactor: 1,
		...(bp.phone ? PHONE_CONTEXT : {}),
	};
}

const JPEG_QUALITY = 72;

// settle()'s fixed render wait, in ms.
const RENDER_SETTLE_MS = 900;

// Settle async client rendering (ECharts, deck.gl map) after a navigation or
// tab switch. We can't wait on full "networkidle" — external avatar images
// (Discord CDN) keep the connection pool busy indefinitely — so cap the idle
// wait and add a fixed render settle.
export async function settle(page: Page): Promise<void> {
	await page.waitForLoadState("networkidle", { timeout: 4000 }).catch(() => {});
	await page.waitForTimeout(RENDER_SETTLE_MS);
	await page.evaluate(() => window.scrollTo(0, 0));
}

// A hard navigation to `route`, then settle(), which also covers hydration:
// `load` fires before SvelteKit hydrates, and a click on an unhydrated
// control does nothing. Throws when the route answers with an error or
// redirects elsewhere.
export async function navigate(
	page: Page,
	baseUrl: string,
	route: string,
): Promise<void> {
	const resp = await page.goto(`${baseUrl}${route}`, { waitUntil: "load" });
	const landed = new URL(page.url()).pathname;
	if (!resp || !resp.ok() || landed !== route.split("?")[0]) {
		throw new Error(
			`${route} did not render (status ${
				resp ? resp.status() : "none"
			}, landed ${landed})`,
		);
	}
	await settle(page);
}

// Capture the current page and return a JPEG buffer. `fullPage` yields the
// viewport rather than the document here: the app scrolls in inner containers
// under a `height: 100%; overflow: hidden` body (src/app.css), so there is no
// document below the fold for it to extend into.
export async function shoot(page: Page): Promise<Buffer> {
	const png = await page.screenshot({ type: "png", fullPage: true });
	return sharp(png).jpeg({ quality: JPEG_QUALITY }).toBuffer();
}

// shoot() yields one viewport, because the app never scrolls the document.
// Each route scrolls one `flex-1 overflow-y-auto` slot under the shell's
// `h-screen` column (src/routes/+layout.svelte), so a taller viewport makes
// the slot taller by the same amount. A shot therefore grows the viewport by
// however far the slot overflows, shoots, and goes back to the breakpoint's
// height for the next screen.
//
// Growing the viewport also grows anything sized in `vh`, such as the article
// editor's `min-h-[40vh]` text area. Such an element comes out taller in the
// shot than a user sees it at the breakpoint.

// The tallest a shot grows to, in breakpoint heights. A longer page, such as
// home, is cut off at the bottom.
const MAX_SHOT_VIEWPORTS = 2;

// Growing can bring content into view that lengthens the page once it loads.
// The viewport grows again for that, this many times at most.
const MAX_GROW_ROUNDS = 3;

// How far the page's scroll slot runs past its visible height, in CSS px.
// The slot is the largest scroller that no other scroller contains. Size
// alone can't pick it: a table wrapper that scrolls sideways also computes
// `overflow-y: auto`, and inside the slot it can be taller than the slot's
// visible box. A view with no scroller, such as the map, has nothing to grow
// and keeps its one-viewport shot. An open modal dialog covers the page, such
// as a game tab a phone opens full screen, so the slot is then looked for
// inside the dialog.
async function slotOverflow(page: Page): Promise<number> {
	return page.evaluate(() => {
		const modal = [...document.querySelectorAll('[aria-modal="true"]')]
			.filter((el) => el.checkVisibility())
			.at(-1);
		const root = modal ?? document;
		const scrollers = [...root.querySelectorAll("*")].filter((el) => {
			const { overflowY } = getComputedStyle(el);
			return overflowY === "auto" || overflowY === "scroll";
		});
		let slot: Element | null = null;
		let slotArea = 0;
		for (const el of scrollers) {
			if (scrollers.some((s) => s !== el && s.contains(el))) continue;
			const area = el.clientWidth * el.clientHeight;
			if (area > slotArea) {
				slot = el;
				slotArea = area;
			}
		}
		return slot ? slot.scrollHeight - slot.clientHeight : 0;
	});
}

// Waits until every image on screen has loaded. A growth brings lazy images
// (`loading="lazy"`) on screen, and they start loading then. settle() would
// not wait for them: a resize is no navigation, so its networkidle wait
// returns at once and only its fixed wait is left. This waits no longer than
// that fixed wait.
async function waitForOnScreenImages(page: Page): Promise<void> {
	await page
		.waitForFunction(
			() =>
				[...document.images].every((img) => {
					const r = img.getBoundingClientRect();
					const onScreen =
						r.width > 0 &&
						r.height > 0 &&
						r.bottom > 0 &&
						r.top < window.innerHeight &&
						r.right > 0 &&
						r.left < window.innerWidth;
					return !onScreen || img.complete;
				}),
			undefined,
			{ timeout: RENDER_SETTLE_MS },
		)
		.catch(() => {});
}

export async function shootFullLength(page: Page): Promise<Buffer> {
	const viewport = page.viewportSize();
	if (!viewport) return shoot(page);
	const maxHeight = viewport.height * MAX_SHOT_VIEWPORTS;
	try {
		let height = viewport.height;
		for (let round = 0; round < MAX_GROW_ROUNDS; round++) {
			const overflow = await slotOverflow(page);
			if (overflow <= 0 || height >= maxHeight) break;
			height = Math.min(height + overflow, maxHeight);
			await page.setViewportSize({ width: viewport.width, height });
			await waitForOnScreenImages(page);
		}
		return await shoot(page);
	} finally {
		await page.setViewportSize(viewport);
	}
}
