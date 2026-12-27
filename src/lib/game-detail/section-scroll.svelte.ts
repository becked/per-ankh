// Scrolling on the analyst view's long page: which section is in view, which
// sections have come near enough to load, and jumps that hold their target
// still while the sections around it load.
import { SvelteSet } from "svelte/reactivity";
import type { GameTabId } from "./game-tabs.svelte";
import { lazyTab } from "./tab-components.svelte";

// The space left above a jump's target, in px. A target under a sticky toolbar
// of its own asks for more with a scroll margin.
const JUMP_GAP = 16;

// A section is in view once its top is this far below the visible top, in px.
// More than JUMP_GAP, so a jump's target counts as in view.
const IN_VIEW_LINE = 96;

// How long nothing may move or load before a jump lets go, in ms.
const SETTLE_MS = 500;

function scrollerOf(el: HTMLElement): HTMLElement | null {
	let parent = el.parentElement;
	while (parent) {
		const { overflowY } = getComputedStyle(parent);
		if (overflowY === "auto" || overflowY === "scroll") return parent;
		parent = parent.parentElement;
	}
	return null;
}

/** Whether a section's component is here, so it takes its own height. */
export function sectionLoaded(tab: GameTabId): boolean {
	const slot = lazyTab(tab);
	return slot === undefined || slot.value !== undefined;
}

export class SectionScroll {
	/** The section in view, or the one a jump is heading for. */
	current = $state<GameTabId>("overview");
	/** The scroller's visible height, which bounds the sticky section list. */
	viewHeight = $state<number | null>(null);
	/** Sections that have come near the view. Each stays mounted from then on. */
	readonly reached = new SvelteSet<GameTabId>(["overview"]);

	#scroller: HTMLElement | null = null;
	#sections: HTMLElement[] = [];
	#bar: HTMLElement | null = null;
	#target: { tab: GameTabId; anchor: string | null } | null = null;
	#frame = 0;
	#movedAt = 0;

	/**
	 * Follows the sections inside `root`, each marked `data-section` with its
	 * tab id. `bar` is the sticky bar over them, whose height counts only while
	 * it is displayed. Returns the cleanup.
	 */
	attach(root: HTMLElement, bar: HTMLElement): () => void {
		const scroller = scrollerOf(root);
		if (!scroller) return () => {};
		this.#scroller = scroller;
		this.#bar = bar;
		this.#sections = [...root.querySelectorAll<HTMLElement>("[data-section]")];
		// The scroller outlives the page's sections, so it can still hold the
		// last game's position. A jump moves it on from here.
		scroller.scrollTop = 0;

		const events = new AbortController();
		const { signal } = events;
		scroller.addEventListener("scroll", () => this.#follow(), {
			passive: true,
			signal,
		});
		// Input that can scroll ends a jump. On the way down, so a jump started
		// by the same key press or click isn't ended by it.
		for (const type of ["wheel", "touchmove", "pointerdown", "keydown"]) {
			window.addEventListener(type, () => this.#release(), {
				capture: true,
				passive: true,
				signal,
			});
		}

		// One screen ahead in either direction.
		const near = new IntersectionObserver(
			(entries) => {
				for (const entry of entries) {
					if (entry.isIntersecting) {
						this.reached.add(this.#idOf(entry.target as HTMLElement));
						near.unobserve(entry.target);
					}
				}
			},
			{ root: scroller, rootMargin: "100% 0px" },
		);
		for (const section of this.#sections) near.observe(section);

		// Safari has no scroll anchoring, so a section that loads above the view
		// would push the page down under the reader.
		const anchored = CSS.supports("overflow-anchor", "auto");
		const heights = new WeakMap<Element, number>();
		const sizes = new ResizeObserver((entries) => {
			this.viewHeight = scroller.clientHeight;
			const viewTop = scroller.getBoundingClientRect().top;
			let grown = 0;
			for (const { target } of entries) {
				if (target === scroller) continue;
				const rect = target.getBoundingClientRect();
				const before = heights.get(target);
				heights.set(target, rect.height);
				if (before === undefined) continue;
				const change = rect.height - before;
				if (rect.bottom - change <= viewTop) grown += change;
			}
			if (grown !== 0 && !anchored && !this.#target) {
				scroller.scrollTop += grown;
			}
		});
		sizes.observe(scroller);
		for (const section of this.#sections) sizes.observe(section);

		return () => {
			this.#release();
			events.abort();
			near.disconnect();
			sizes.disconnect();
			this.#scroller = null;
		};
	}

	/**
	 * Puts a section, or a block inside it, at the top of the view, and keeps it
	 * there until the sections near it have loaded or the reader scrolls.
	 */
	jump(tab: GameTabId, anchor: string | null = null): void {
		this.#release();
		this.reached.add(tab);
		this.current = tab;
		this.#target = { tab, anchor };
		this.#movedAt = performance.now();
		this.#hold();
	}

	#idOf(section: HTMLElement): GameTabId {
		return section.dataset.section as GameTabId;
	}

	#release(): void {
		cancelAnimationFrame(this.#frame);
		this.#target = null;
	}

	#hold = (): void => {
		if (!this.#target) return;
		const now = performance.now();
		if (this.#align(this.#target) || this.#loading()) this.#movedAt = now;
		if (now - this.#movedAt > SETTLE_MS) {
			this.#release();
			return;
		}
		this.#frame = requestAnimationFrame(this.#hold);
	};

	#loading(): boolean {
		return [...this.reached].some(
			(tab) => !sectionLoaded(tab) && !lazyTab(tab)?.failed,
		);
	}

	/** Scrolls the target into place. True when that moved the page. */
	#align(target: { tab: GameTabId; anchor: string | null }): boolean {
		const scroller = this.#scroller;
		const section = this.#sections.find((s) => this.#idOf(s) === target.tab);
		if (!scroller || !section) return false;
		// The block is missing until its section loads, and where the tab's own
		// filter hides it. The section's top stands in for it.
		const el =
			(target.anchor !== null
				? section.querySelector<HTMLElement>(
						`[data-block="${CSS.escape(target.anchor)}"]`,
					)
				: null) ?? section;
		const margin = parseFloat(getComputedStyle(el).scrollMarginTop) || 0;
		const before = scroller.scrollTop;
		scroller.scrollTop +=
			el.getBoundingClientRect().top -
			this.#viewTop(scroller) -
			Math.max(JUMP_GAP, margin);
		return Math.abs(scroller.scrollTop - before) > 1;
	}

	/** The top of what the reader can see, below the sticky bar. */
	#viewTop(scroller: HTMLElement): number {
		return (
			scroller.getBoundingClientRect().top + (this.#bar?.offsetHeight ?? 0)
		);
	}

	#follow(): void {
		const scroller = this.#scroller;
		if (!scroller || this.#target || this.#sections.length === 0) return;
		const line = this.#viewTop(scroller) + IN_VIEW_LINE;
		// A short last section can't reach the top, so the end of the page is its.
		const atEnd =
			scroller.scrollTop > 0 &&
			scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1;
		const section = atEnd
			? this.#sections.at(-1)
			: this.#sections.findLast((s) => s.getBoundingClientRect().top <= line);
		this.current = section ? this.#idOf(section) : "overview";
	}
}
