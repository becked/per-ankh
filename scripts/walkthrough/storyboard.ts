// The walkthrough video's storyboard: every entry in order, with its
// interactions and captions. `./per-ankh walkthrough` records the shots
// against the running app and draws the cards on a page of it (./cards.ts).
//
// A shot's `prepare` is not recorded: it navigates and waits for the page.
// Its `perform` is the take. Captions are set from inside `perform`, at the
// moment they should appear, so a caption that quotes a number reads it from
// the page or the game data at record time.

import type { Locator, Page } from "playwright";

import { navigate, settle } from "../lib/page-capture";
import type { Pointer } from "./recorder";

// What a shot is recorded against, resolved before the first shot runs.
export interface WalkthroughSubject {
	gameId: string;
	totalTurns: number;
	tournamentSlug: string;
	tournamentName: string;
	// Absolute paths of the saves the upload shot picks.
	uploadFiles: string[];
}

export interface ShotContext {
	page: Page;
	baseUrl: string;
	pointer: Pointer;
	subject: WalkthroughSubject;
	caption(text: string): void;
}

// The xfade transition into an entry from the one before it. The first
// entry has none.
export type Transition = "fade" | "fadeblack";

export interface Shot {
	kind: "shot";
	// File stem of the take, its clip and its stills.
	id: string;
	transition?: Transition;
	// The most seconds the shot's clip runs. A longer take plays faster to
	// fit. Unset, the take plays at the speed it was recorded.
	fit?: number;
	prepare(ctx: ShotContext): Promise<void>;
	perform(ctx: ShotContext): Promise<void>;
}

// A title or end card. Drawn on a page of the app and screenshotted (see
// ./cards.ts), rather than recorded.
export interface Card {
	kind: "card";
	id: string;
	transition?: Transition;
	// The header's wordmark, enlarged, at the top of the card.
	wordmark: boolean;
	// Large text, under the wordmark when there is one.
	title: string | null;
	// Smaller text, under the title, or under the wordmark when there is no
	// title.
	subtitle: string | null;
	seconds: number;
}

export type Entry = Shot | Card;

// The game-detail tabs the montage clicks through, with the caption each one
// gets. `then` runs on the tab after its hold.
const MONTAGE_TABS: {
	label: string;
	caption: string;
	then?: (ctx: ShotContext) => Promise<void>;
}[] = [
	{
		label: "Military",
		caption: "Military Power, with leaders, laws and techs marked below",
	},
	{ label: "Techs", caption: "Techs and Science Sources" },
	{
		label: "Economy",
		caption: "GDP, with cities founded, wonders and calamities marked below",
	},
	{ label: "Families", caption: "Leaders and succession", then: openLeader },
];

// How long the montage holds each tab after the click, in ms.
const MONTAGE_HOLD_MS = 2200;

// How long the montage holds the leader's popover, in ms.
const LEADER_HOLD_MS = 2600;

// How many saves the upload shot picks.
export const UPLOAD_FILE_COUNT = 3;

// The question the stats shot asks Explore.
const EXPLORE_QUESTION = "Who built the most archers in multiplayer duels";

// How long the stats shot waits for Explore's answer, in ms. The answer can
// be a model call.
const ASK_TIMEOUT_MS = 60_000;

async function open(ctx: ShotContext, route: string): Promise<void> {
	await navigate(ctx.page, ctx.baseUrl, route);
	await ctx.pointer.place();
}

function tab(page: Page, label: string): Locator {
	return page.getByRole("tab", { name: label, exact: true });
}

// Clicks a link, waits for `arrived`, then settles the page. A shot that
// ends on the screen the next shot opens on ends with this: settle()'s
// render wait outlasts the crossfade, so the fade joins two frames of the
// same screen.
async function clickThrough(
	ctx: ShotContext,
	link: Locator,
	arrived: Locator,
): Promise<void> {
	await ctx.pointer.click(link, 900);
	await arrived.waitFor({ state: "visible" });
	await settle(ctx.page);
}

// Clicks the first leader card on the Families tab, which opens that leader's
// popover. The cards are the tab's first popover triggers: the Succession
// section comes before the legitimacy chart and the family charts.
async function openLeader(ctx: ShotContext): Promise<void> {
	const { page, pointer } = ctx;
	const panel = page.getByRole("tabpanel", { name: "Families", exact: true });
	await pointer.click(
		panel.locator('button[aria-haspopup="dialog"]').first(),
		700,
	);
	await panel
		.locator('button[aria-expanded="true"]')
		.waitFor({ state: "visible" });
	await page.waitForTimeout(LEADER_HOLD_MS);
}

// Opens the game and clicks through the montage's tabs once, unrecorded.
// Every tab but Overview is a lazy chunk, and ECharts is another; once they
// have loaded, a recorded click shows the tab at once rather than its
// fallback.
async function openGameWarm(ctx: ShotContext): Promise<void> {
	await open(ctx, `/games/${ctx.subject.gameId}`);
	await tab(ctx.page, "Overview").waitFor({ state: "visible" });
	for (const { label } of MONTAGE_TABS) {
		const trigger = tab(ctx.page, label);
		if ((await trigger.count()) === 0) throw new Error(`No ${label} tab.`);
		await trigger.click();
		await settle(ctx.page);
	}
	await tab(ctx.page, "Overview").click();
	await settle(ctx.page);
	await ctx.pointer.place();
}

// The map opens on the final turn once its deck is built. The deck waits for
// the terrain, improvements-base and nation-alias loads, and the city banners
// render once it exists, so a banner on screen means the map is up.
async function openMap(ctx: ShotContext): Promise<void> {
	await open(ctx, `/games/${ctx.subject.gameId}/map`);
	await ctx.page
		.locator("button.city-banner")
		.first()
		.waitFor({ state: "visible", timeout: 30_000 });
	await settle(ctx.page);
	await ctx.pointer.place();
}

interface Box {
	x: number;
	y: number;
	width: number;
	height: number;
}

// The map's box: the largest canvas on the page, which is deck.gl's.
async function mapBox(page: Page): Promise<Box> {
	const boxes = await page.locator("canvas").evaluateAll((els) =>
		els.map((el) => {
			const r = el.getBoundingClientRect();
			return { x: r.left, y: r.top, width: r.width, height: r.height };
		}),
	);
	if (boxes.length === 0) throw new Error("The map has no canvas.");
	return boxes.reduce((a, b) =>
		b.width * b.height > a.width * a.height ? b : a,
	);
}

// The label of the capital nearest the middle of the settled map: the middle
// of the box around every city's banner. Zoomed in on a capital near an edge
// of the map, the shot would show the map's edge.
async function centralCapital(page: Page): Promise<string> {
	const banners = await page.locator("button.city-banner").evaluateAll((els) =>
		els.map((el) => {
			const r = el.getBoundingClientRect();
			return {
				label: el.querySelector(".banner-name")?.textContent ?? "",
				capital: el.querySelector(".capital-marker") != null,
				x: r.left + r.width / 2,
				y: r.top + r.height / 2,
			};
		}),
	);
	const capitals = banners.filter((b) => b.capital);
	if (capitals.length === 0) throw new Error("The map shows no capital.");
	const xs = banners.map((b) => b.x);
	const ys = banners.map((b) => b.y);
	const mid = {
		x: (Math.min(...xs) + Math.max(...xs)) / 2,
		y: (Math.min(...ys) + Math.max(...ys)) / 2,
	};
	const dist = (c: { x: number; y: number }) =>
		(c.x - mid.x) ** 2 + (c.y - mid.y) ** 2;
	const nearest = capitals.reduce((a, b) => (dist(b) < dist(a) ? b : a));
	// The label starts with the capital's star, which hasText would also have
	// to match.
	return nearest.label.replace("★", "").trim();
}

export const STORYBOARD: Entry[] = [
	{
		kind: "card",
		id: "title",
		wordmark: true,
		title: null,
		subtitle: "Old World Save Analytics",
		seconds: 3,
	},
	{
		kind: "shot",
		id: "home",
		transition: "fadeblack",
		async prepare(ctx) {
			await open(ctx, "/");
			await ctx.page
				.getByRole("heading", {
					name: "Parse, analyze and share your Old World games",
					exact: true,
				})
				.waitFor({ state: "visible" });
		},
		// Scrolls the page down half a screen and back, then clicks Global
		// Stats in the call to action, which is at the top of the page. The
		// page scrolls in the slot under <main>, not the document.
		async perform(ctx) {
			const { page } = ctx;
			const slot = page.locator("main > div.overflow-y-auto");
			await page.waitForTimeout(1500);
			await slot.evaluate((el) =>
				el.scrollBy({ top: el.clientHeight / 2, behavior: "smooth" }),
			);
			await page.waitForTimeout(2500);
			await slot.evaluate((el) => el.scrollTo({ top: 0, behavior: "smooth" }));
			await page.waitForTimeout(900);
			await clickThrough(
				ctx,
				page.getByRole("link", { name: "Global Stats", exact: true }),
				statsViews(page),
			);
		},
	},
	{
		kind: "shot",
		id: "stats",
		transition: "fade",
		// Explore first, so its route has loaded and the recorded click shows
		// it at once rather than its skeleton.
		async prepare(ctx) {
			await open(ctx, "/stats/explore");
			await questionInput(ctx.page).waitFor({ state: "visible" });
			await open(ctx, "/stats");
			await statsViews(ctx.page).waitFor({ state: "visible" });
		},
		// Opens Explore, types the question and asks it, then clicks the
		// header's Upload link. The first ask of the question on a day calls
		// Workers AI; the ask's answer cache answers it for the rest of that
		// day. A refusal fails the shot rather than being recorded.
		async perform(ctx) {
			const { page, pointer } = ctx;
			await page.waitForTimeout(2000);
			const input = questionInput(page);
			await clickThrough(
				ctx,
				statsViews(page).getByRole("link", { name: "Explore", exact: true }),
				input,
			);
			await pointer.click(input, 700);
			await input.pressSequentially(EXPLORE_QUESTION, { delay: 45 });
			await page.waitForTimeout(400);
			// The builder under the question has an Ask button of its own.
			await pointer.click(
				input
					.locator("xpath=..")
					.getByRole("button", { name: "Ask", exact: true }),
				600,
			);
			const refusal = page.locator("#ask-refusal");
			await page
				.getByRole("table")
				.or(refusal)
				.first()
				.waitFor({ state: "visible", timeout: ASK_TIMEOUT_MS })
				.catch(() => {
					throw new Error(
						`Explore showed no rows for "${EXPLORE_QUESTION}" in ` +
							`${ASK_TIMEOUT_MS / 1000} s.`,
					);
				});
			if (await refusal.isVisible()) {
				const text = (await refusal.textContent())?.trim();
				throw new Error(`Explore refused the question: ${text}`);
			}
			await page.waitForTimeout(3000);
			await clickThrough(
				ctx,
				page.getByRole("link", { name: "Upload saves", exact: true }),
				chooseFiles(page),
			);
		},
	},
	{
		kind: "shot",
		id: "upload",
		transition: "fade",
		fit: 8,
		async prepare(ctx) {
			await open(ctx, "/upload");
			await chooseFiles(ctx.page).waitFor({ state: "visible" });
		},
		// Stops at the nation picker. "Upload" is never pressed, so the run
		// adds no game.
		async perform(ctx) {
			const { page, pointer, subject } = ctx;
			ctx.caption("Upload your saves. Each one is parsed in your browser.");
			const chooser = page.waitForEvent("filechooser");
			await pointer.click(chooseFiles(page));
			await (await chooser).setFiles(subject.uploadFiles);
			const upload = page.getByRole("button", { name: /^Upload \d+ saves?$/ });
			await upload.waitFor({ state: "visible" });
			const deadline = Date.now() + 120_000;
			while (!(await upload.isEnabled())) {
				if (Date.now() > deadline) {
					throw new Error("The saves did not finish parsing in 2 minutes.");
				}
				await page.waitForTimeout(200);
			}
			const picker = page.getByText("Which nation were you?").first();
			await pointer.moveOnto(picker, 900);
			await page.waitForTimeout(1800);
		},
	},
	{
		kind: "shot",
		id: "momentum",
		transition: "fadeblack",
		async prepare(ctx) {
			await openGameWarm(ctx);
			await momentumChart(ctx.page).scrollIntoViewIfNeeded();
			await ctx.pointer.place();
		},
		// The chart has no tooltip: the pointer's turn drives the panel under
		// it, so the sweep is what shows the panel changing.
		async perform(ctx) {
			const { page, pointer } = ctx;
			const box = await momentumChart(page).boundingBox();
			if (!box) throw new Error("The momentum chart has no box.");
			// Inside the plot area: MomentumPanel's grid is 44 left, 16 right,
			// 44 top and 32 bottom.
			const left = box.x + 48;
			const right = box.x + box.width - 20;
			const midY = box.y + 44 + (box.height - 76) / 2;
			ctx.caption("Momentum: who was winning, turn by turn");
			await pointer.moveTo(left, midY, 900);
			await pointer.moveTo(right, midY, 4200);
			await page.waitForTimeout(900);
		},
	},
	{
		kind: "shot",
		id: "tabs",
		transition: "fade",
		async prepare(ctx) {
			await openGameWarm(ctx);
		},
		async perform(ctx) {
			const { page, pointer } = ctx;
			for (const { label, caption, then } of MONTAGE_TABS) {
				await pointer.click(tab(page, label), 600);
				ctx.caption(caption);
				// The pane fades in over 0.3 s.
				await page.waitForTimeout(MONTAGE_HOLD_MS);
				await then?.(ctx);
			}
		},
	},
	{
		kind: "shot",
		id: "map-replay",
		transition: "fade",
		fit: 7,
		async prepare(ctx) {
			await openMap(ctx);
		},
		// Fast Forward on the final turn starts the replay from turn 1, on a
		// 150 ms interval. Each turn's map rebuild can outlast the interval, so
		// the wait allows a second a turn. The take runs to the final turn, and
		// `fit` speeds it up.
		async perform(ctx) {
			const { page, pointer, subject } = ctx;
			ctx.caption("Replay the turns of the map");
			await pointer.click(
				page.getByRole("button", { name: "Fast Forward", exact: true }),
				800,
			);
			// The playing button is labelled Pause until the final turn.
			const pause = page.getByRole("button", { name: "Pause", exact: true });
			await pause.waitFor({ state: "visible", timeout: 5000 });
			await pause.waitFor({
				state: "hidden",
				timeout: subject.totalTurns * 1000,
			});
			await page.waitForTimeout(900);
		},
	},
	{
		kind: "shot",
		id: "map-city",
		transition: "fade",
		async prepare(ctx) {
			await openMap(ctx);
		},
		// Drags the most central capital down the map, zooms in on it with the
		// wheel, then hovers the banner, which opens the city card after 200 ms.
		// The card opens above the banner, and the drag leaves it the room. The
		// drag moves the city sideways only into the middle 40% of the map: a
		// zoom pushes the map's edges away from the point it centres on, and a
		// city dragged away from a near edge would bring that edge into view.
		// The pointer grabs and zooms just under the banner, on the map itself:
		// a press or a wheel over the banner goes to the banner's button, not
		// to the map.
		async perform(ctx) {
			const { page, pointer } = ctx;
			const map = await mapBox(page);
			const label = await centralCapital(page);
			const banner = page
				.locator("button.city-banner")
				.filter({ hasText: label })
				.first();
			ctx.caption("Hover a city to see its details");
			const box = await banner.boundingBox();
			if (!box) throw new Error(`No banner box for ${label}.`);
			const grab = { x: box.x + box.width / 2, y: box.y + box.height + 14 };
			const dropAt = {
				x: Math.min(
					Math.max(grab.x, map.x + map.width * 0.3),
					map.x + map.width * 0.7,
				),
				y: map.y + map.height * 0.7,
			};
			await pointer.moveTo(grab.x, grab.y, 900);
			await page.mouse.down();
			await pointer.moveTo(dropAt.x, dropAt.y, 1000);
			await page.mouse.up();
			await page.waitForTimeout(300);
			// Small wheel steps, so the zoom reads as one movement. It stops a
			// little past the zoom where the banner gets its full frame.
			let extra = 0;
			for (let step = 0; step < 40 && extra < 2; step++) {
				await page.mouse.wheel(0, -30);
				await page.waitForTimeout(60);
				const full = await banner.evaluate(
					(el) => !el.classList.contains("is-label"),
				);
				if (full) extra++;
			}
			await page.waitForTimeout(500);
			await pointer.moveOnto(banner, 700);
			await page.waitForTimeout(2600);
		},
	},
	{
		kind: "shot",
		id: "tournament",
		transition: "fade",
		async prepare(ctx) {
			const route = `/tournaments/${ctx.subject.tournamentSlug}`;
			await open(ctx, route);
			await ctx.page
				.getByRole("navigation", { name: "Tournament views" })
				.waitFor({ state: "visible" });
			// A tournament in its championship opens the division cards on
			// Standings, and a complete one on Rounds. The first division is put
			// on Rounds, so the recorded click on its Standings changes the view.
			await tab(ctx.page, "Rounds").first().click();
			await settle(ctx.page);
			await championship(ctx.page).evaluate((el) =>
				el.scrollIntoView({ block: "start" }),
			);
			await ctx.pointer.place();
		},
		// The championship card comes first, on its Bracket view. The division
		// cards follow, the first on its Rounds view, so the Swiss standings
		// are a click on the first division's Standings toggle.
		async perform(ctx) {
			const { page, pointer, subject } = ctx;
			ctx.caption(
				`${subject.tournamentName}: Swiss rounds, then a championship bracket`,
			);
			await pointer.moveOnto(championship(page), 900);
			await page.waitForTimeout(2200);
			const standings = tab(page, "Standings").nth(1);
			await standings.evaluate((el) =>
				el.scrollIntoView({ behavior: "smooth", block: "center" }),
			);
			await page.waitForTimeout(900);
			await pointer.click(standings, 700);
			ctx.caption("Swiss standings");
			await page.waitForTimeout(2600);
		},
	},
	{
		kind: "card",
		id: "end",
		transition: "fadeblack",
		wordmark: false,
		title: "per-ankh.app",
		subtitle: null,
		seconds: 3,
	},
];

// The momentum chart's canvas. The panel's one stable hook is its "How
// momentum is calculated" button, a child of the panel's root.
function momentumChart(page: Page): Locator {
	return page
		.getByRole("button", { name: "How momentum is calculated" })
		.locator("xpath=..")
		.locator("canvas")
		.first();
}

// The upload screen's file picker.
function chooseFiles(page: Page): Locator {
	return page.getByText("Choose files", { exact: true });
}

// The Charts/Explore links under the Global Stats title. The skeleton shown
// while a navigation to either view is pending draws no such navigation.
function statsViews(page: Page): Locator {
	return page.getByRole("navigation", { name: "Global stats views" });
}

// Explore's question box.
function questionInput(page: Page): Locator {
	return page.getByRole("textbox", { name: "Your question", exact: true });
}

// The championship card's heading. The bracket diagram is under it.
function championship(page: Page): Locator {
	return page.getByRole("heading", { name: "Championship", exact: true });
}
