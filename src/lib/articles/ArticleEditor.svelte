<script lang="ts">
	// The article editor (issue #401): Tiptap on plain @tiptap/core, created on
	// mount. Only the editor route imports this component, so Tiptap is in
	// that route's chunk and nowhere else, and the route is client-rendered,
	// so Tiptap never runs on the server.
	//
	// Three writes:
	//   - autosave, a moment after the last edit, to the working copy. Never
	//     classified. Each save names the revision it was made from, and the
	//     Worker refuses a stale one (STALE_DRAFT) rather than let a second
	//     tab overwrite newer text.
	//   - publish, which flushes any pending save first, then runs the text
	//     gate over the working copy. An accept opens the published article. A
	//     refusal names what tripped, and the published version, if there is
	//     one, stays live.
	//   - an image upload, on paste, drop or the toolbar's picker. The file is
	//     downscaled to the stored variant game screenshots use, screened by
	//     the same gate, and inserted with the address the Worker returns.
	//
	// Delete is in the button group with Publish, for a draft or a published
	// article alike, and leaves the author on their Articles tab.
	//
	// Download and Print are in that group too: the author's own copies of the
	// article (issue #447). Download saves first, then fetches a ZIP of the
	// working copy as Markdown with its images. Print prints this page: the
	// print rules for .article-print in app.css hide everything but the title and
	// the text. Both are here and not on the published page because this is the
	// author's own page, so neither reaches a reader, and a draft is only here.
	//
	// The terms are prompted off the endpoints' 403 TERMS_NOT_ACCEPTED, the
	// screenshot uploader's shape: the action that was refused runs again once
	// the account accepts.
	import { onDestroy, onMount } from "svelte";
	import { beforeNavigate, goto } from "$app/navigation";
	import { resolve } from "$app/paths";
	import { Editor, type EditorEvents, type JSONContent } from "@tiptap/core";
	import { FileHandler } from "@tiptap/extension-file-handler";
	import { findTable, isInTable, selectedRect } from "@tiptap/pm/tables";
	import type { EditorView } from "@tiptap/pm/view";
	import {
		ApiError,
		cloudApi,
		UnauthorizedError,
		type OwnArticle,
	} from "$lib/api-cloud";
	import { signInDialog } from "$lib/auth/sign-in";
	import { saveBlobAs } from "$lib/utils/download";
	import {
		DownscaleFailure,
		downscaleToStoredVariant,
	} from "$lib/screenshots/downscale";
	import Terms from "$lib/terms/Terms.svelte";
	import { alertDialog, confirmDialog } from "$lib/ui/confirm";
	import {
		COMPACT_BTN,
		DESTRUCTIVE_FILLED_BTN,
		INPUT_CLASS,
		PRIMARY_BTN,
		SECONDARY_BTN,
	} from "$lib/ui/classes";
	import PanelInset from "$lib/ui/PanelInset.svelte";
	import {
		ARTICLE_TEXT_MAX,
		ARTICLE_TITLE_MAX,
		ARTICLE_TOO_LONG_MESSAGE,
		isArticleLinkHref,
	} from "./content";
	import { ARTICLE_FRAME_CLASS, ARTICLE_PAGE_CLASS } from "./classes";
	import { articleSchemaExtensions } from "./editor-extensions";
	import {
		cellSlice,
		dropsWhole,
		holdsLeafBlock,
		holdsTable,
	} from "./cell-slice";
	import { flattenPastedTables } from "./paste";

	// `articlesHref` is the author's Articles tab. A draft's line links to it, and
	// a deleted article leaves them there.
	let {
		article: initial,
		articlesHref,
	}: { article: OwnArticle; articlesHref: string } = $props();

	// The article's id and the revision the editor last saved. Not reactive:
	// nothing renders them.
	// svelte-ignore state_referenced_locally
	const articleId = initial.article_id;
	// svelte-ignore state_referenced_locally
	let rev = initial.rev;

	// svelte-ignore state_referenced_locally
	let title = $state(initial.title);
	// svelte-ignore state_referenced_locally
	const published = initial.published;
	// svelte-ignore state_referenced_locally
	let hasUnpublished = $state(initial.has_unpublished_changes);
	let textLength = $state(0);

	type SaveState = "saved" | "pending" | "failed" | "stale" | "too_long";
	let saveState = $state<SaveState>("saved");
	// Why the last save failed, until a save succeeds. Not reactive: nothing
	// renders it. autosave compares it across a save, and saveFirst reports it.
	let saveFailure: string | null = null;
	let publishing = $state(false);
	let deleting = $state(false);
	let downloading = $state(false);
	let uploads = $state(0);

	// The action TERMS_NOT_ACCEPTED refused, run again once the account
	// accepts. Prompted once per action: a second refusal after accepting is
	// not a terms problem, so it falls through to the error dialog. `action`
	// names it in the panel's heading.
	let termsRetry = $state<{
		action: "upload" | "publish";
		run: () => Promise<void>;
	} | null>(null);
	let accepting = $state(false);

	// Toolbar state. `version` moves on every transaction, which is what makes
	// the active-state reads below re-run.
	let version = $state(0);
	let linkOpen = $state(false);
	let linkHref = $state("");
	let tableBarOpen = $state(false);

	let host: HTMLDivElement;
	let editor: Editor | null = null;
	// Where a drop lands, for transformPasted. A drop goes where the pointer
	// is, not where the cursor is. A paste clears it.
	let dropAt: number | null = null;

	// The document as of the last edit, kept so a save that runs after the
	// editor is destroyed (a navigation away) still has something to send.
	let lastDoc: JSONContent | null = null;

	// ---------- Autosave ----------

	const SAVE_DELAY_MS = 1500;
	let saveTimer: ReturnType<typeof setTimeout> | null = null;
	let inFlight: Promise<void> | null = null;
	let dirty = false;

	function currentDoc(): JSONContent | null {
		if (editor && !editor.isDestroyed) return editor.getJSON();
		return lastDoc;
	}

	function changed(): void {
		dirty = true;
		hasUnpublished = true;
		if (saveState !== "stale") saveState = "pending";
		if (saveTimer) clearTimeout(saveTimer);
		saveTimer = setTimeout(() => void autosave(), SAVE_DELAY_MS);
	}

	const SAVE_FAILED_TITLE = "Couldn't save the article";

	// The timer's save. It reports a failure when saving starts to fail, or
	// fails for a new reason, and not on every retry after that: an outage
	// would otherwise open a dialog at each pause in typing. The toolbar's
	// status says "Not saved" in between.
	async function autosave(): Promise<void> {
		const before = saveFailure;
		await flush();
		if (saveFailure != null && saveFailure !== before) {
			alertDialog({ title: SAVE_FAILED_TITLE, message: saveFailure });
		}
	}

	// Save now if anything is unsaved. True when the working copy on the
	// server matches the editor.
	async function flush(): Promise<boolean> {
		if (saveTimer) {
			clearTimeout(saveTimer);
			saveTimer = null;
		}
		while (inFlight) await inFlight;
		if (saveState === "stale") return false;
		if (!dirty) return saveState === "saved";
		if (textLength > ARTICLE_TEXT_MAX) {
			saveState = "too_long";
			return false;
		}
		const doc = currentDoc();
		if (!doc) return false;
		const body = { title, doc, rev };
		dirty = false;
		let ok = false;
		inFlight = (async () => {
			try {
				const res = await cloudApi.saveArticle(articleId, body);
				rev = res.rev;
				ok = true;
			} catch (err) {
				dirty = true;
				if (err instanceof UnauthorizedError) {
					// "Not saved" in the toolbar, with no failure message: the
					// sign-in dialog is the explanation, so autosave opens no
					// alert over it.
					saveState = "failed";
					askSignIn();
					return;
				}
				if (err instanceof ApiError && err.code === "STALE_DRAFT") {
					saveState = "stale";
					saveFailure = err.message;
					return;
				}
				saveState = "failed";
				saveFailure =
					err instanceof ApiError
						? err.message
						: "The article saves again after your next edit.";
			}
		})();
		await inFlight;
		inFlight = null;
		if (!ok) return false;
		saveFailure = null;
		if (dirty) {
			saveState = "pending";
			saveTimer = setTimeout(() => void autosave(), SAVE_DELAY_MS);
			return false;
		}
		saveState = "saved";
		return true;
	}

	function onTitleInput(): void {
		changed();
	}

	// A tab close or reload with unsaved text asks first; an in-app
	// navigation saves on the way out.
	beforeNavigate(({ willUnload, cancel }) => {
		if (!dirty && !inFlight) return;
		if (willUnload) {
			cancel();
			return;
		}
		void flush();
	});

	// ---------- Images ----------

	function isImage(file: File): boolean {
		return file.type.startsWith("image/");
	}

	// Returns the position just after the table that holds `pos`. Uses the
	// cursor when `pos` is null. Returns null outside a table. A cell holds
	// text only, and an image inserted in one splits the table in two. This
	// runs when the upload finishes, because the cursor can move into a table
	// while the upload runs.
	function afterTable(ed: Editor, pos: number | null): number | null {
		const table = findTable(
			ed.state.doc.resolve(pos ?? ed.state.selection.from),
		);
		return table ? table.pos + table.node.nodeSize : null;
	}

	// The document position under a drop's pointer, or null off the document.
	function dropPos(view: EditorView, event: DragEvent): number | null {
		return (
			view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos ?? null
		);
	}

	async function uploadImages(
		files: File[],
		pos: number | null,
	): Promise<void> {
		// Where the next image goes. Each edit made while an image uploads
		// moves it, and so does each image put there, so several images land
		// in order, at the place they were pasted or dropped.
		let at = pos;
		const follow = ({ transaction }: EditorEvents["transaction"]) => {
			if (at != null) at = transaction.mapping.map(at);
		};
		const ed = editor;
		ed?.on("transaction", follow);
		try {
			for (let i = 0; i < files.length; i++) {
				const file = files[i];
				uploads++;
				try {
					const variant = await downscaleToStoredVariant(file);
					const form = new FormData();
					form.append("image", variant.webp, "image.webp");
					const { image } = await cloudApi.uploadArticleImage(articleId, form);
					const node = { type: "image", attrs: { src: image.url } };
					if (!editor || editor.isDestroyed) return;
					const place = afterTable(editor, at) ?? at;
					const chain = pos == null ? editor.chain().focus() : editor.chain();
					if (place == null) {
						chain.insertContent(node).run();
					} else {
						at = place;
						chain.insertContentAt(place, node).run();
					}
				} catch (err) {
					if (err instanceof UnauthorizedError) {
						askSignIn();
						return;
					}
					if (
						err instanceof ApiError &&
						err.code === "TERMS_NOT_ACCEPTED" &&
						termsRetry == null
					) {
						const rest = files.slice(i);
						const from = at;
						termsRetry = {
							action: "upload",
							run: () => uploadImages(rest, from),
						};
						return;
					}
					alertDialog({
						title: "Couldn't upload that image",
						message:
							err instanceof DownscaleFailure || err instanceof ApiError
								? err.message
								: "Try again.",
					});
				} finally {
					uploads--;
				}
			}
		} finally {
			ed?.off("transaction", follow);
		}
	}

	function onPickImage(event: Event): void {
		const input = event.target as HTMLInputElement;
		const files = [...(input.files ?? [])];
		// Cleared, so picking the same file again after a refusal still fires.
		input.value = "";
		if (files.length > 0) void uploadImages(files, null);
	}

	// Save now, for an action that reads the saved working copy: publish and
	// download. A save that can't go through opens a dialog every time, unlike
	// autosave's, because the author just asked for this; `title` heads the one
	// for an article too long to save. An edit that landed mid-save is the one
	// false return with no dialog. The save it scheduled still runs.
	async function saveFirst(title: string): Promise<boolean> {
		if (await flush()) return true;
		if (saveState === "too_long") {
			alertDialog({ title, message: ARTICLE_TOO_LONG_MESSAGE });
		} else if (saveFailure != null) {
			alertDialog({ title: SAVE_FAILED_TITLE, message: saveFailure });
		}
		return false;
	}

	// ---------- Publish ----------

	async function publish(): Promise<void> {
		if (publishing) return;
		publishing = true;
		try {
			if (!(await saveFirst("Couldn't publish"))) return;
			const res = await cloudApi.publishArticle(articleId, rev);
			await goto(resolve("/articles/[slug]", { slug: res.article.slug }));
		} catch (err) {
			if (err instanceof UnauthorizedError) {
				askSignIn();
				return;
			}
			if (
				err instanceof ApiError &&
				err.code === "TERMS_NOT_ACCEPTED" &&
				termsRetry == null
			) {
				termsRetry = { action: "publish", run: publish };
				return;
			}
			if (err instanceof ApiError && err.code === "STALE_DRAFT") {
				saveState = "stale";
			}
			// Every refusal carries a message written for the author — the
			// question that tripped, the cap, the rate limit — so it is shown
			// as it came.
			alertDialog({
				title: "Couldn't publish",
				message: err instanceof ApiError ? err.message : "Try again.",
			});
		} finally {
			publishing = false;
		}
	}

	// ---------- Delete ----------

	async function remove(): Promise<void> {
		if (deleting) return;
		const ok = await confirmDialog({
			title: "Delete this article?",
			message: published
				? "The article, its page and its images are removed for good. Its address stops working."
				: "The draft and its images are removed for good.",
			confirmLabel: "Delete",
			destructive: true,
		});
		if (!ok) return;
		deleting = true;
		try {
			await cloudApi.deleteArticle(articleId);
			// Nothing left to save: without this, leaving would flush unsaved
			// edits to an article that is gone.
			if (saveTimer) clearTimeout(saveTimer);
			dirty = false;
			// eslint-disable-next-line svelte/no-navigation-without-resolve -- the caller builds it from profileHref(), a resolve() result; lint can't see through the prop
			await goto(articlesHref);
		} catch (err) {
			if (err instanceof UnauthorizedError) {
				askSignIn();
				return;
			}
			alertDialog({
				title: "Couldn't delete the article",
				message: err instanceof ApiError ? err.message : "Try again.",
			});
		} finally {
			deleting = false;
		}
	}

	// ---------- Download ----------

	const DOWNLOAD_FAILED_TITLE = "Couldn't download the article";

	async function download(): Promise<void> {
		if (downloading) return;
		downloading = true;
		try {
			if (!(await saveFirst(DOWNLOAD_FAILED_TITLE))) return;
			const { blob, filename } = await cloudApi.exportArticle(articleId);
			saveBlobAs(blob, filename);
		} catch (err) {
			if (err instanceof UnauthorizedError) {
				askSignIn();
				return;
			}
			alertDialog({
				title: DOWNLOAD_FAILED_TITLE,
				message: err instanceof ApiError ? err.message : "Try again.",
			});
		} finally {
			downloading = false;
		}
	}

	async function agreeAndContinue(): Promise<void> {
		const retry = termsRetry;
		if (!retry) return;
		accepting = true;
		try {
			await cloudApi.acceptTerms();
		} catch (err) {
			if (err instanceof UnauthorizedError) {
				askSignIn();
				return;
			}
			alertDialog({
				title: "Couldn't record that you agreed",
				message: err instanceof ApiError ? err.message : "Try again.",
			});
			return;
		} finally {
			accepting = false;
		}
		await retry.run();
		termsRetry = null;
	}

	// The session expired after the editor loaded. The dialog keeps the editor
	// on screen; leaving for Discord with unsaved text asks first, like any
	// other unload (beforeNavigate above).
	function askSignIn(): void {
		signInDialog({
			reason: "Sign in to keep editing this article.",
			signedOut: true,
		});
	}

	// ---------- Toolbar ----------

	function active(name: string, attrs?: Record<string, unknown>): boolean {
		void version;
		return editor?.isActive(name, attrs) ?? false;
	}

	// Whether the selection starts in a table, where a paste or an inserted
	// block goes. A cell holds text only, so the block buttons are off then,
	// and Table opens or closes the table toolbar.
	const inTable = $derived.by(() => {
		void version;
		return editor != null && findTable(editor.state.selection.$from) != null;
	});

	// Which table commands act on the selection, each by its own test in
	// prosemirror-tables. Add and delete row and column act when the
	// selection's head is in a cell (isInTable). They won't delete every row
	// or every column of a table, and do nothing when asked, so those buttons
	// are off when the selected cells, or the cell at the cursor, cover every
	// row or every column. Delete table acts on the table around the
	// selection's anchor.
	const tableCommands = $derived.by(() => {
		void version;
		const state = editor?.state;
		if (state == null) return null;
		const rect = isInTable(state) ? selectedRect(state) : null;
		return {
			addRowOrColumn: rect != null,
			deleteRow:
				rect != null && !(rect.top === 0 && rect.bottom === rect.map.height),
			deleteColumn:
				rect != null && !(rect.left === 0 && rect.right === rect.map.width),
			deleteTable: findTable(state.selection.$anchor) != null,
		};
	});

	// eslint-disable-next-line no-unused-vars -- parameter in callback signature
	function run(command: (e: Editor) => void): void {
		if (editor) command(editor);
	}

	// Outside a table, Table adds one and opens the table toolbar. In a table,
	// Table opens or closes the table toolbar. Clicking into a table doesn't
	// open the table toolbar, so the page doesn't jump down a row under the
	// pointer.
	function pressTable(): void {
		if (!editor) return;
		if (inTable) {
			tableBarOpen = !tableBarOpen;
			editor.commands.focus();
			return;
		}
		editor
			.chain()
			.focus()
			.insertTable({ rows: 3, cols: 3, withHeaderRow: false })
			.run();
		tableBarOpen = true;
	}

	function openLink(): void {
		if (!editor) return;
		linkHref = (editor.getAttributes("link").href as string | undefined) ?? "";
		linkOpen = true;
	}

	function applyLink(): void {
		if (!editor) return;
		const href = linkHref.trim();
		if (!isArticleLinkHref(href)) {
			alertDialog({
				title: "Couldn't add that link",
				message: "Links must start with http:// or https://",
			});
			return;
		}
		editor.chain().focus().extendMarkRange("link").setLink({ href }).run();
		linkOpen = false;
	}

	function removeLink(): void {
		editor?.chain().focus().extendMarkRange("link").unsetLink().run();
		linkOpen = false;
	}

	// ---------- Lifecycle ----------

	onMount(() => {
		editor = new Editor({
			element: host,
			extensions: [
				...articleSchemaExtensions,
				// Any image type, as the picker below and the screenshot uploader
				// accept: the downscaler re-encodes whatever the browser can
				// decode. allowedMimeTypes matches exact types only, so paste and
				// drop filter here instead.
				FileHandler.configure({
					onPaste: (ed, files) =>
						void uploadImages(files.filter(isImage), ed.state.selection.from),
					onDrop: (_ed, files, pos) =>
						void uploadImages(files.filter(isImage), pos),
				}),
			],
			content: initial.doc,
			editorProps: {
				attributes: {
					class: `article-prose min-h-[40vh] ${ARTICLE_PAGE_CLASS} focus:outline-none`,
				},
				// ProseMirror reads a drop through transformPasted right after
				// these handlers run.
				handleDOMEvents: {
					drop: (view, event) => {
						dropAt = dropPos(view, event);
						return false;
					},
					paste: () => {
						dropAt = null;
						return false;
					},
				},
				// Pasted <img> tags point at other hosts, which a save refuses.
				// Images come in as files instead, through the handler above.
				// A pasted table becomes an article's plain grid (./paste.ts).
				transformPastedHTML: (html) =>
					flattenPastedTables(html.replace(/<img\b[^>]*>/gi, "")),
				// Content moved within the article into a cell becomes its text
				// (transformPasted below), unless it goes in whole (dropsWhole).
				// An image or a divider in it would be lost, so that move is
				// refused, and nothing moves. A copy loses nothing, so it goes in
				// as its text.
				handleDrop: (view, event, _slice, moved) => {
					const dragged = view.dragging?.slice;
					if (
						!moved ||
						dragged == null ||
						dropsWhole(dragged) ||
						!holdsLeafBlock(dragged)
					) {
						return false;
					}
					const pos = dropPos(view, event);
					return pos != null && findTable(view.state.doc.resolve(pos)) != null;
				},
				// A paste or a drop into a cell becomes what the cell can hold
				// (./cell-slice.ts).
				transformPasted: (slice, view) => {
					const at = dropAt;
					dropAt = null;
					const place = view.state.doc.resolve(at ?? view.state.selection.from);
					if (findTable(place) == null) return slice;
					return cellSlice(slice, view.state.schema, at == null);
				},
			},
			onCreate: ({ editor: ed }) => {
				textLength = ed.state.doc.textContent.length;
			},
			onUpdate: ({ editor: ed }) => {
				textLength = ed.state.doc.textContent.length;
				changed();
				// With no table left, none of the table commands can act, and
				// Table would add a table rather than close the row.
				if (tableBarOpen && !holdsTable(ed.state.doc.content)) {
					tableBarOpen = false;
				}
			},
			onTransaction: () => {
				version++;
			},
		});
	});

	onDestroy(() => {
		if (editor && !editor.isDestroyed) {
			lastDoc = editor.getJSON();
			editor.destroy();
		}
		editor = null;
	});

	// Nothing while saved or waiting to save: the status speaks up only when
	// a save can't go through, or an image is uploading.
	const statusText = $derived(
		[
			{
				saved: null,
				pending: null,
				failed: "Not saved",
				stale: "Changed in another tab. Reload to keep editing.",
				too_long: "Too long to save",
			}[saveState],
			uploads > 0
				? `Uploading ${uploads === 1 ? "an image" : `${uploads} images`}`
				: null,
		]
			.filter((part) => part != null)
			.join(" · "),
	);

	const canPublish = $derived(
		!publishing &&
			uploads === 0 &&
			saveState !== "stale" &&
			(published == null || hasUnpublished),
	);

	// Download reads the saved working copy, as Publish does, so it waits on
	// the same uploads and staleness.
	const canDownload = $derived(
		!downloading && !deleting && uploads === 0 && saveState !== "stale",
	);

	const toolbarBtn = (on: boolean) =>
		`${COMPACT_BTN} ${on ? "bg-surface-raised-hover text-orange" : ""}`;
</script>

<!-- The published page's frame, with the title and the toolbar as insets
     above the page the author writes in. -->
<div class="{ARTICLE_FRAME_CLASS} space-y-3">
	<PanelInset>
		<!-- The row breaks only between the title and the button group. The
		     title's 16rem basis is the width the row wraps on, so on a phone the
		     title takes the first line and the buttons go below it. -->
		<div class="flex flex-wrap items-end gap-3">
			<label class="block min-w-0 grow basis-64">
				<span class="mb-1 block text-sm font-bold text-tan">Title</span>
				<input
					type="text"
					class="{INPUT_CLASS} w-full text-lg text-gray-200"
					maxlength={ARTICLE_TITLE_MAX}
					bind:value={title}
					oninput={onTitleInput}
				/>
			</label>
			<div class="flex flex-wrap items-end gap-3">
				<button
					type="button"
					class={PRIMARY_BTN}
					disabled={!canPublish}
					onclick={publish}
				>
					{published ? "Publish changes" : "Publish"}
				</button>
				<button
					type="button"
					class={SECONDARY_BTN}
					title="The article as Markdown, with its images, in a ZIP file"
					disabled={!canDownload}
					onclick={download}
				>
					Download
				</button>
				<button
					type="button"
					class={SECONDARY_BTN}
					title="Print the article, or save it as a PDF"
					onclick={() => window.print()}
				>
					Print
				</button>
				<button
					type="button"
					class={DESTRUCTIVE_FILLED_BTN}
					disabled={deleting || publishing || downloading}
					onclick={remove}
				>
					Delete
				</button>
			</div>
		</div>
		{#if published == null}
			<!-- Fixed, not tied to the save state: the draft exists from the
			     moment New article is clicked. -->
			<p class="mt-2 text-sm text-gray-400">
				Saved as a draft on your
				<!-- The caller builds articlesHref from profileHref(), a resolve()
				     result; lint can't see through the prop. -->
				<!-- eslint-disable svelte/no-navigation-without-resolve -->
				<a
					href={articlesHref}
					class="text-orange transition-colors hover:text-tan">Articles</a
				>
				tab.
				<!-- eslint-enable svelte/no-navigation-without-resolve -->
			</p>
		{/if}
	</PanelInset>

	{#if termsRetry}
		<PanelInset>
			<h3 class="mb-2 text-sm font-bold text-tan">
				Before you {termsRetry.action}
			</h3>
			<Terms />
			<p class="mb-3 mt-2 text-sm leading-relaxed text-gray-400">
				Uploading or publishing constitutes agreement to these rules.
			</p>
			<div class="flex flex-wrap items-center gap-2">
				<button
					type="button"
					class={PRIMARY_BTN}
					disabled={accepting}
					onclick={agreeAndContinue}
				>
					I agree — continue
				</button>
				<button
					type="button"
					class={SECONDARY_BTN}
					disabled={accepting}
					onclick={() => (termsRetry = null)}
				>
					Cancel
				</button>
			</div>
		</PanelInset>
	{/if}

	<!-- Sticky in the route's scroll pane, so the controls stay in reach down
	     a long article. The link row is inside it for the same reason: Link
	     opens it under the toolbar wherever the author has scrolled to. -->
	<PanelInset class="sticky top-0 z-10">
		<div class="flex flex-wrap items-center gap-1">
			<!-- A cell holds text only, so the block buttons are off in a
			     table. Image stays on: uploadImages puts it after the table. -->
			<div
				class="flex flex-wrap items-center gap-1"
				role="toolbar"
				aria-label="Formatting"
			>
				<button
					type="button"
					class={toolbarBtn(active("bold"))}
					aria-pressed={active("bold")}
					onclick={() => run((e) => e.chain().focus().toggleBold().run())}
					><strong>B</strong></button
				>
				<button
					type="button"
					class={toolbarBtn(active("italic"))}
					aria-pressed={active("italic")}
					onclick={() => run((e) => e.chain().focus().toggleItalic().run())}
					><em>I</em></button
				>
				<button
					type="button"
					class={toolbarBtn(active("heading", { level: 2 }))}
					aria-pressed={active("heading", { level: 2 })}
					disabled={inTable}
					onclick={() =>
						run((e) => e.chain().focus().toggleHeading({ level: 2 }).run())}
					>Heading</button
				>
				<button
					type="button"
					class={toolbarBtn(active("heading", { level: 3 }))}
					aria-pressed={active("heading", { level: 3 })}
					disabled={inTable}
					onclick={() =>
						run((e) => e.chain().focus().toggleHeading({ level: 3 }).run())}
					>Subheading</button
				>
				<button
					type="button"
					class={toolbarBtn(active("bulletList"))}
					aria-pressed={active("bulletList")}
					disabled={inTable}
					onclick={() => run((e) => e.chain().focus().toggleBulletList().run())}
					>Bullets</button
				>
				<button
					type="button"
					class={toolbarBtn(active("orderedList"))}
					aria-pressed={active("orderedList")}
					disabled={inTable}
					onclick={() =>
						run((e) => e.chain().focus().toggleOrderedList().run())}
					>Numbers</button
				>
				<button
					type="button"
					class={toolbarBtn(active("blockquote"))}
					aria-pressed={active("blockquote")}
					disabled={inTable}
					onclick={() => run((e) => e.chain().focus().toggleBlockquote().run())}
					>Quote</button
				>
				<button
					type="button"
					class={COMPACT_BTN}
					disabled={inTable}
					onclick={() =>
						run((e) => e.chain().focus().setHorizontalRule().run())}
					>Divider</button
				>
				<!-- A new table is three rows and three columns, the first row
				     the header. -->
				<button
					type="button"
					class={toolbarBtn(tableBarOpen)}
					aria-pressed={tableBarOpen}
					onclick={pressTable}>Table</button
				>
				<button
					type="button"
					class={toolbarBtn(active("link") || linkOpen)}
					aria-pressed={active("link")}
					onclick={openLink}>Link</button
				>
				<label class="{COMPACT_BTN} cursor-pointer">
					Image
					<input
						type="file"
						accept="image/*"
						multiple
						class="sr-only"
						onchange={onPickImage}
					/>
				</label>
			</div>
			<p class="ml-auto text-xs text-tan" aria-live="polite">{statusText}</p>
		</div>

		<!-- The table commands, opened and closed by Table, and closed when the
		     article has no table left. Each is off when its command can't act on
		     the selection, as outside a table. A row or column is added after
		     the cursor's. -->
		{#if tableBarOpen}
			<div
				class="mt-2 flex flex-wrap items-center gap-1"
				role="toolbar"
				aria-label="Table"
			>
				<button
					type="button"
					class={COMPACT_BTN}
					disabled={!tableCommands?.addRowOrColumn}
					onclick={() => run((e) => e.chain().focus().addRowAfter().run())}
					>Add row</button
				>
				<button
					type="button"
					class={COMPACT_BTN}
					disabled={!tableCommands?.addRowOrColumn}
					onclick={() => run((e) => e.chain().focus().addColumnAfter().run())}
					>Add column</button
				>
				<button
					type="button"
					class={COMPACT_BTN}
					disabled={!tableCommands?.deleteRow}
					onclick={() => run((e) => e.chain().focus().deleteRow().run())}
					>Delete row</button
				>
				<button
					type="button"
					class={COMPACT_BTN}
					disabled={!tableCommands?.deleteColumn}
					onclick={() => run((e) => e.chain().focus().deleteColumn().run())}
					>Delete column</button
				>
				<button
					type="button"
					class={COMPACT_BTN}
					disabled={!tableCommands?.deleteTable}
					onclick={() => run((e) => e.chain().focus().deleteTable().run())}
					>Delete table</button
				>
			</div>
		{/if}

		{#if linkOpen}
			<div class="mt-2 flex flex-wrap items-center gap-2">
				<label class="flex min-w-0 flex-1 items-center gap-2 text-sm text-tan">
					Address
					<input
						type="url"
						class="{INPUT_CLASS} min-w-0 flex-1 text-sm text-gray-200"
						bind:value={linkHref}
						onkeydown={(e) => {
							if (e.key === "Enter") {
								e.preventDefault();
								applyLink();
							}
						}}
					/>
				</label>
				<button type="button" class={COMPACT_BTN} onclick={applyLink}
					>Apply</button
				>
				{#if active("link")}
					<button type="button" class={COMPACT_BTN} onclick={removeLink}
						>Remove link</button
					>
				{/if}
				<button
					type="button"
					class={COMPACT_BTN}
					onclick={() => (linkOpen = false)}>Cancel</button
				>
			</div>
		{/if}
	</PanelInset>

	<!-- What Print prints: the title and the page. The title shows in print
	     only, where the input above is hidden with the rest of the editor. -->
	<div class="article-print">
		{#if title.trim() !== ""}
			<h1 class="mb-6 hidden text-3xl font-bold print:block">{title}</h1>
		{/if}
		<div bind:this={host}></div>
	</div>
</div>
