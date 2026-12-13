// The walkthrough's title and end cards, drawn in the browser on a page of
// the running app so they use the app's own CSS: Inter at the optical size
// Chrome picks for each font size, the colour variables in src/app.css, and
// the header's wordmark itself. Each card is one screenshot, which the
// assembly holds for the card's length.

import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { BrowserContext } from "playwright";

import { settle } from "../lib/page-capture";
import type { Card } from "./storyboard";

// How many times the card enlarges the header's wordmark. A transform scales
// it rather than a larger font size, so it keeps the header's proportions:
// the underline grows with the text, and Inter keeps the optical size the
// header draws it at.
const WORDMARK_SCALE = 4;

// The page the cards are drawn over. Any page under the app's header would
// do. This one is light, and the context's session lets it render.
const CARD_ROUTE = "/upload";

const LAYER_ID = "walkthrough-card";

// Draws each card and returns its screenshot's path, by card id. The cards
// get a page of their own, which has no cursor: the cursor's init script is
// on the recording page only.
export async function drawCards(
	context: BrowserContext,
	baseUrl: string,
	cards: Card[],
	dir: string,
): Promise<Map<string, string>> {
	await mkdir(dir, { recursive: true });
	const page = await context.newPage();
	try {
		const resp = await page.goto(`${baseUrl}${CARD_ROUTE}`, {
			waitUntil: "load",
		});
		if (!resp || !resp.ok()) {
			throw new Error(
				`${CARD_ROUTE} did not render (status ${resp ? resp.status() : "none"}).`,
			);
		}
		await settle(page);
		const images = new Map<string, string>();
		for (const card of cards) {
			// One full-screen layer on the page background, the card's content
			// centred in a column. The wordmark is a clone of the header's, so a
			// change to it in CloudHeader.svelte reaches the card.
			await page.evaluate(
				({ id, wordmark, title, subtitle, scale }) => {
					document.getElementById(id)?.remove();
					const layer = document.createElement("div");
					layer.id = id;
					layer.style.cssText = [
						"position: fixed",
						"inset: 0",
						"z-index: 2147483647",
						"display: flex",
						"flex-direction: column",
						"align-items: center",
						"justify-content: center",
						"gap: 40px",
						"background: rgb(var(--color-blue-gray))",
					].join(";");
					document.body.appendChild(layer);
					if (wordmark) {
						const source = document.querySelector(
							'a[aria-label="Per Ankh — home"] > div',
						);
						if (!source) {
							throw new Error("The header's wordmark is not on the page.");
						}
						const mark = source.cloneNode(true) as HTMLElement;
						const frame = document.createElement("div");
						frame.appendChild(mark);
						layer.appendChild(frame);
						// The transform leaves the layout box at its unscaled size, so
						// the frame takes the scaled size for the column to lay out.
						const box = mark.getBoundingClientRect();
						mark.style.width = `${box.width}px`;
						mark.style.transformOrigin = "0 0";
						mark.style.transform = `scale(${scale})`;
						frame.style.width = `${box.width * scale}px`;
						frame.style.height = `${box.height * scale}px`;
					}
					if (title != null) {
						const el = document.createElement("div");
						el.textContent = title;
						el.style.cssText =
							"font-size: 112px; font-weight: 700; " +
							"color: rgb(var(--color-gray-200))";
						layer.appendChild(el);
					}
					if (subtitle != null) {
						const el = document.createElement("div");
						el.textContent = subtitle;
						el.style.cssText =
							"font-size: 44px; font-weight: 400; " +
							"color: rgb(var(--color-tan))";
						layer.appendChild(el);
					}
				},
				{
					id: LAYER_ID,
					wordmark: card.wordmark,
					title: card.title,
					subtitle: card.subtitle,
					scale: WORDMARK_SCALE,
				},
			);
			// Fonts, then two frames, so the screenshot is of the painted card.
			await page.evaluate(async () => {
				await document.fonts.ready;
				await new Promise<void>((resolve) =>
					requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
				);
			});
			const file = path.join(dir, `${card.id}.png`);
			await page.screenshot({ path: file, type: "png" });
			images.set(card.id, file);
		}
		return images;
	} finally {
		await page.close();
	}
}
