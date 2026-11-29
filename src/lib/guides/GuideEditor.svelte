<script lang="ts">
	// The guide editor (issue #401): Tiptap on plain @tiptap/core, created on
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
	//     gate over the working copy. A refusal names what tripped, and the
	//     published version, if there is one, stays live.
	//   - an image upload, on paste, drop or the toolbar's picker. The file is
	//     downscaled to the stored variant game screenshots use, screened by
	//     the same gate, and inserted with the address the Worker returns.
	//
	// The terms are prompted off the endpoints' 403 TERMS_NOT_ACCEPTED, the
	// screenshot uploader's shape: the action that was refused runs again once
	// the account accepts.
	import { onDestroy, onMount } from "svelte";
	import { beforeNavigate, goto } from "$app/navigation";
	import { resolve } from "$app/paths";
	import { page } from "$app/state";
	import { Editor, type JSONContent } from "@tiptap/core";
	import { FileHandler } from "@tiptap/extension-file-handler";
	import {
		ApiError,
		cloudApi,
		UnauthorizedError,
		type OwnGuide,
	} from "$lib/api-cloud";
	import {
		DownscaleFailure,
		downscaleToStoredVariant,
	} from "$lib/screenshots/downscale";
	import { MIN_LONG_EDGE } from "$lib/screenshots/stored-variant";
	import Terms from "$lib/terms/Terms.svelte";
	import { confirmDialog } from "$lib/ui/confirm";
	import {
		COMPACT_BTN,
		DESTRUCTIVE_BTN,
		INPUT_CLASS,
		PRIMARY_BTN,
		SECONDARY_BTN,
	} from "$lib/ui/classes";
	import PanelInset from "$lib/ui/PanelInset.svelte";
	import { formatLongDate } from "$lib/utils/formatting";
	import { loginBounce } from "$lib/utils/safe-next";
	import { GUIDE_TEXT_MAX, GUIDE_TITLE_MAX, isGuideLinkHref } from "./content";
	import { GUIDE_FRAME_CLASS, GUIDE_PAGE_CLASS } from "./classes";
	import { guideSchemaExtensions } from "./editor-extensions";

	// `guidesHref` is the author's Guides tab, where a deleted guide leaves
	// them.
	let { guide: initial, guidesHref }: { guide: OwnGuide; guidesHref: string } =
		$props();

	// The guide's id and the revision the editor last saved. Not reactive:
	// nothing renders them.
	// svelte-ignore state_referenced_locally
	const guideId = initial.guide_id;
	// svelte-ignore state_referenced_locally
	let rev = initial.rev;

	// svelte-ignore state_referenced_locally
	let title = $state(initial.title);
	// svelte-ignore state_referenced_locally
	let slug = $state(initial.slug);
	// svelte-ignore state_referenced_locally
	let published = $state(initial.published);
	// svelte-ignore state_referenced_locally
	let hasUnpublished = $state(initial.has_unpublished_changes);
	let textLength = $state(0);

	type SaveState =
		"saved" | "pending" | "saving" | "failed" | "stale" | "too_long";
	let saveState = $state<SaveState>("saved");
	// Why the last save failed. Separate from `error`, which a publish or an
	// upload sets: a later save that succeeds clears this one, and must not
	// clear a publish refusal the author is still fixing.
	let saveError = $state<string | null>(null);
	let error = $state<string | null>(null);
	let notice = $state<string | null>(null);
	let publishing = $state(false);
	let uploads = $state(0);
	let deleting = $state(false);

	// The action TERMS_NOT_ACCEPTED refused, run again once the account
	// accepts. Prompted once per action: a second refusal after accepting is
	// not a terms problem, so it falls through to the error line. `action`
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

	let host: HTMLDivElement;
	let editor: Editor | null = null;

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
		notice = null;
		if (saveState !== "stale") saveState = "pending";
		if (saveTimer) clearTimeout(saveTimer);
		saveTimer = setTimeout(() => void flush(), SAVE_DELAY_MS);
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
		if (textLength > GUIDE_TEXT_MAX) {
			saveState = "too_long";
			return false;
		}
		const doc = currentDoc();
		if (!doc) return false;
		const body = { title, doc, rev };
		dirty = false;
		saveState = "saving";
		let ok = false;
		inFlight = (async () => {
			try {
				const res = await cloudApi.saveGuide(guideId, body);
				rev = res.rev;
				ok = true;
			} catch (err) {
				dirty = true;
				if (err instanceof UnauthorizedError) {
					await bounceToLogin();
					return;
				}
				if (err instanceof ApiError && err.code === "STALE_DRAFT") {
					saveState = "stale";
					saveError = err.message;
					return;
				}
				saveState = "failed";
				saveError =
					err instanceof ApiError ? err.message : "Couldn't save the guide";
			}
		})();
		await inFlight;
		inFlight = null;
		if (!ok) return false;
		saveError = null;
		if (dirty) {
			saveState = "pending";
			saveTimer = setTimeout(() => void flush(), SAVE_DELAY_MS);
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

	async function uploadImages(
		files: File[],
		pos: number | null,
	): Promise<void> {
		for (let i = 0; i < files.length; i++) {
			const file = files[i];
			uploads++;
			try {
				const variant = await downscaleToStoredVariant(file);
				if (Math.max(variant.width, variant.height) < MIN_LONG_EDGE) {
					error = `Images need to be at least ${MIN_LONG_EDGE} px on the long edge. That one came out ${variant.width}×${variant.height}.`;
					continue;
				}
				const form = new FormData();
				form.append("image", variant.webp, "image.webp");
				const { image } = await cloudApi.uploadGuideImage(guideId, form);
				const node = { type: "image", attrs: { src: image.url } };
				if (!editor || editor.isDestroyed) return;
				if (pos == null) editor.chain().focus().insertContent(node).run();
				else editor.chain().insertContentAt(pos, node).run();
			} catch (err) {
				if (err instanceof UnauthorizedError) {
					await bounceToLogin();
					return;
				}
				if (
					err instanceof ApiError &&
					err.code === "TERMS_NOT_ACCEPTED" &&
					termsRetry == null
				) {
					const rest = files.slice(i);
					termsRetry = {
						action: "upload",
						run: () => uploadImages(rest, pos),
					};
					return;
				}
				error =
					err instanceof DownscaleFailure || err instanceof ApiError
						? err.message
						: "Couldn't upload that image";
			} finally {
				uploads--;
			}
		}
	}

	function onPickImage(event: Event): void {
		const input = event.target as HTMLInputElement;
		const files = [...(input.files ?? [])];
		// Cleared, so picking the same file again after a refusal still fires.
		input.value = "";
		if (files.length > 0) void uploadImages(files, null);
	}

	// ---------- Publish ----------

	async function publish(): Promise<void> {
		if (publishing) return;
		error = null;
		notice = null;
		publishing = true;
		try {
			if (!(await flush())) return;
			const res = await cloudApi.publishGuide(guideId, rev);
			slug = res.guide.slug;
			published = res.guide.published;
			hasUnpublished = res.guide.has_unpublished_changes;
			rev = res.guide.rev;
			notice = "Published.";
		} catch (err) {
			if (err instanceof UnauthorizedError) {
				await bounceToLogin();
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
			error = err instanceof ApiError ? err.message : "Couldn't publish";
		} finally {
			publishing = false;
		}
	}

	async function agreeAndContinue(): Promise<void> {
		const retry = termsRetry;
		if (!retry) return;
		accepting = true;
		error = null;
		try {
			await cloudApi.acceptTerms();
		} catch (err) {
			if (err instanceof UnauthorizedError) {
				await bounceToLogin();
				return;
			}
			error =
				err instanceof ApiError
					? err.message
					: "Couldn't record that you agreed";
			return;
		} finally {
			accepting = false;
		}
		await retry.run();
		termsRetry = null;
	}

	// ---------- Delete ----------

	async function remove(): Promise<void> {
		if (deleting) return;
		const ok = await confirmDialog({
			title: "Delete this guide?",
			message: published
				? "The guide, its page and its images are removed for good. Its address stops working."
				: "The draft and its images are removed for good.",
			confirmLabel: "Delete",
			destructive: true,
		});
		if (!ok) return;
		deleting = true;
		try {
			dirty = false;
			await cloudApi.deleteGuide(guideId);
			// eslint-disable-next-line svelte/no-navigation-without-resolve -- the caller builds it from profileHref(), a resolve() result; lint can't see through the prop
			await goto(guidesHref);
		} catch (err) {
			if (err instanceof UnauthorizedError) {
				await bounceToLogin();
				return;
			}
			error =
				err instanceof ApiError ? err.message : "Couldn't delete the guide";
		} finally {
			deleting = false;
		}
	}

	async function bounceToLogin(): Promise<void> {
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- dynamic next-query construction; resolve()'s branded types don't admit dynamic search strings
		await goto(loginBounce(page.url));
	}

	// ---------- Toolbar ----------

	function active(name: string, attrs?: Record<string, unknown>): boolean {
		void version;
		return editor?.isActive(name, attrs) ?? false;
	}

	// eslint-disable-next-line no-unused-vars -- parameter in callback signature
	function run(command: (e: Editor) => void): void {
		if (editor) command(editor);
	}

	function openLink(): void {
		if (!editor) return;
		linkHref = (editor.getAttributes("link").href as string | undefined) ?? "";
		linkOpen = true;
	}

	function applyLink(): void {
		if (!editor) return;
		const href = linkHref.trim();
		if (!isGuideLinkHref(href)) {
			error = "Links must start with http:// or https://";
			return;
		}
		error = null;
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
				...guideSchemaExtensions,
				// Any image type, as the picker below and the screenshot uploader
				// accept: the downscaler re-encodes whatever the browser can
				// decode. allowedMimeTypes matches exact types only, so paste and
				// drop filter here instead.
				FileHandler.configure({
					onPaste: (ed, files) =>
						void uploadImages(files.filter(isImage), ed.state.selection.anchor),
					onDrop: (_ed, files, pos) =>
						void uploadImages(files.filter(isImage), pos),
				}),
			],
			content: initial.doc,
			editorProps: {
				attributes: {
					class: `guide-prose min-h-[40vh] ${GUIDE_PAGE_CLASS} focus:outline-none`,
				},
				// Pasted <img> tags point at other hosts, which a save refuses.
				// Images come in as files instead, through the handler above.
				transformPastedHTML: (html) => html.replace(/<img\b[^>]*>/gi, ""),
			},
			onCreate: ({ editor: ed }) => {
				textLength = ed.state.doc.textContent.length;
			},
			onUpdate: ({ editor: ed }) => {
				textLength = ed.state.doc.textContent.length;
				changed();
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

	const statusText = $derived(
		{
			saved: "Saved",
			pending: "Unsaved changes",
			saving: "Saving…",
			failed: "Not saved",
			stale: "Changed in another tab. Reload to keep editing.",
			too_long: "Too long to save",
		}[saveState],
	);

	const canPublish = $derived(
		!publishing &&
			uploads === 0 &&
			saveState !== "stale" &&
			(published == null || hasUnpublished),
	);

	const toolbarBtn = (on: boolean) =>
		`${COMPACT_BTN} ${on ? "bg-surface-raised-hover text-orange" : ""}`;
</script>

<div class="space-y-3">
	<div class="flex flex-wrap items-center justify-between gap-3">
		<p class="text-sm text-tan" aria-live="polite">
			{statusText}
			{#if uploads > 0}
				· Uploading {uploads === 1 ? "an image" : `${uploads} images`}…
			{/if}
		</p>
		<div class="flex flex-wrap items-center gap-2">
			{#if published && slug}
				<a
					href={resolve("/guides/[slug]", { slug })}
					class="text-sm text-orange hover:underline"
				>
					View published guide
				</a>
			{/if}
			<button
				type="button"
				class={PRIMARY_BTN}
				disabled={!canPublish}
				onclick={publish}
			>
				{publishing ? "Publishing…" : published ? "Publish changes" : "Publish"}
			</button>
		</div>
	</div>

	{#if saveError}
		<p class="text-sm font-bold text-danger">{saveError}</p>
	{/if}
	{#if error}
		<p class="text-sm font-bold text-danger">{error}</p>
	{/if}
	{#if notice}
		<p class="text-sm text-success">{notice}</p>
	{/if}
	{#if published && hasUnpublished}
		<p class="text-sm text-gray-400">
			Readers see the version published {formatLongDate(
				published.published_at,
				"UTC",
			)}. Publish to replace it with this one.
		</p>
	{/if}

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
					{accepting ? "Continuing…" : "I agree — continue"}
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

	<label class="block">
		<span class="mb-1 block text-sm font-bold text-tan">Title</span>
		<input
			type="text"
			class="{INPUT_CLASS} w-full text-lg text-gray-200"
			maxlength={GUIDE_TITLE_MAX}
			bind:value={title}
			oninput={onTitleInput}
		/>
	</label>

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
			onclick={() =>
				run((e) => e.chain().focus().toggleHeading({ level: 2 }).run())}
			>Heading</button
		>
		<button
			type="button"
			class={toolbarBtn(active("heading", { level: 3 }))}
			aria-pressed={active("heading", { level: 3 })}
			onclick={() =>
				run((e) => e.chain().focus().toggleHeading({ level: 3 }).run())}
			>Subheading</button
		>
		<button
			type="button"
			class={toolbarBtn(active("bulletList"))}
			aria-pressed={active("bulletList")}
			onclick={() => run((e) => e.chain().focus().toggleBulletList().run())}
			>Bullets</button
		>
		<button
			type="button"
			class={toolbarBtn(active("orderedList"))}
			aria-pressed={active("orderedList")}
			onclick={() => run((e) => e.chain().focus().toggleOrderedList().run())}
			>Numbers</button
		>
		<button
			type="button"
			class={toolbarBtn(active("blockquote"))}
			aria-pressed={active("blockquote")}
			onclick={() => run((e) => e.chain().focus().toggleBlockquote().run())}
			>Quote</button
		>
		<button
			type="button"
			class={COMPACT_BTN}
			onclick={() => run((e) => e.chain().focus().setHorizontalRule().run())}
			>Divider</button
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
		<span
			class="ml-auto text-xs {textLength > GUIDE_TEXT_MAX
				? 'font-bold text-danger'
				: 'text-gray-400'}"
		>
			{textLength.toLocaleString("en-US")} / {GUIDE_TEXT_MAX.toLocaleString(
				"en-US",
			)} characters
		</span>
	</div>

	{#if linkOpen}
		<div class="flex flex-wrap items-center gap-2">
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

	<div bind:this={host} class={GUIDE_FRAME_CLASS}></div>

	<div class="flex justify-end">
		<button
			type="button"
			class={DESTRUCTIVE_BTN}
			disabled={deleting}
			onclick={remove}
		>
			{deleting ? "Deleting…" : "Delete guide"}
		</button>
	</div>
</div>
