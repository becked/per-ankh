<script lang="ts">
	// The question input on /stats/explore (issue #380): a question in plain
	// language, which the Worker translates into a selection. On success the
	// page navigates to that selection, so the builder below fills with the
	// question as the model read it and the results panel answers it — the
	// same path a hand-built question takes.
	//
	// Before anything has been asked, example questions sit under the input as
	// links to stored selections.
	//
	// A refusal is one line under the input, and the builder keeps working
	// whatever the reason. A question Explore can't answer can bring related
	// selections, shown as links under that line. The page learns that the
	// feature is switched off only from a refused submit: the catalog is
	// edge-cached for five minutes, so an on/off flag there would show the wrong
	// state after a toggle. An expired session opens the sign-in dialog, and
	// sign-in comes back to this page.

	import { untrack } from "svelte";
	import { afterNavigate, beforeNavigate, goto } from "$app/navigation";
	import { resolve } from "$app/paths";
	import { page } from "$app/state";
	import { ApiError, cloudApi, UnauthorizedError } from "$lib/api-cloud";
	import { signInDialog } from "$lib/auth/sign-in";
	import { ASK_BTN, COARSE_TAP_TARGET, INPUT_CLASS } from "$lib/ui/classes";
	import PanelInset from "$lib/ui/PanelInset.svelte";
	import { ASK_UNMATCHED_LEAD, ASK_UNSUPPORTED_LEAD } from "./copy";
	import { describeDraft } from "./describe";
	import { EXAMPLE_QUESTIONS } from "./examples";
	import { ASK_QUESTION_MAX } from "./limits";
	import { draftFromParams } from "./selection";
	import type { QueryCatalog } from "./types";

	// The selection on screen in words (describeDraft), or "" when nothing
	// has been asked yet.
	let { described, catalog }: { described: string; catalog: QueryCatalog } =
		$props();

	// The input opens on that description. Without it, a page reached by a
	// link would show an empty question box above an answered query.
	//
	// The description follows the selection as it changes (the builder, the
	// back button, Reset), but only while it is still what the input holds.
	// Text somebody typed stays in the input, whether or not it was asked.
	// `placed` is the description last put there, so the effect can tell the
	// two apart. untrack() marks both as initial values only.
	let question = $state(untrack(() => described));
	let placed = untrack(() => described);

	// .pre, so the new description is in the input before the new rows paint.
	$effect.pre(() => {
		const next = described;
		if (untrack(() => question) === placed) question = next;
		placed = next;
	});

	let asking = $state(false);
	let refusal = $state<{ line: string; suggestions: string[] } | null>(null);

	// A refusal belongs to the question on screen when it was asked, so any
	// navigation clears it. A link to a query is an example or a suggestion,
	// and the input then shows that query in words even if something was typed.
	// The Explore tab is a link to no query, so it leaves typed text alone.
	afterNavigate(({ type }) => {
		refusal = null;
		if (type === "link" && placed !== "") question = placed;
	});

	// Counts navigations as they start, so submit() can tell that the visitor
	// has gone to another query while its question was pending.
	let navigations = 0;
	beforeNavigate(() => {
		navigations += 1;
	});

	function suggestionText(selection: string): string {
		return describeDraft(
			draftFromParams(catalog, new URLSearchParams(selection)),
			catalog,
		);
	}

	const BUILDER_WORKS = "The query builder below still works.";

	// The line a refused submit shows. The Worker's message is the text, so
	// the wording lives in one place, and the per-account limit it names is
	// the configured one. A limit or the switch is the feature declining, so
	// the line adds that the builder is still there. A question the catalog
	// cannot express, or a name that matched nothing, gets a lead-in before
	// the message, which names what failed.
	function refusalLine(err: unknown): string {
		if (!(err instanceof ApiError)) {
			return `Couldn't reach the server. ${BUILDER_WORKS}`;
		}
		switch (err.code) {
			case "ASK_DISABLED":
			case "ASK_UNAVAILABLE":
			case "RATE_LIMIT_ASK_USER":
			case "RATE_LIMIT_ASK_IP":
			case "RATE_LIMIT_ASK_GLOBAL":
			case "RATE_LIMIT_ASK_BUDGET":
			case "RATE_LIMIT_ASK_DAILY":
				return `${err.message}. ${BUILDER_WORKS}`;
			case "ASK_UNSUPPORTED":
				return `${ASK_UNSUPPORTED_LEAD} ${err.message}`;
			case "ASK_UNMATCHED":
				return `${ASK_UNMATCHED_LEAD} ${err.message}`;
			default:
				return err.message;
		}
	}

	async function submit(event: SubmitEvent): Promise<void> {
		event.preventDefault();
		const text = question.trim();
		if (text === "" || asking) return;
		asking = true;
		refusal = null;
		const asked = navigations;
		try {
			const { selection } = await cloudApi.askQuery(text);
			if (navigations !== asked) return;
			// Built rather than mutated, as the builder's own run() does it.
			const next = new URL(`${page.url.pathname}?${selection}`, page.url);
			// eslint-disable-next-line svelte/no-navigation-without-resolve -- search-param-only update on the current route; URL objects are SvelteKit's documented dynamic-nav API
			await goto(next, { keepFocus: true, noScroll: true });
		} catch (err) {
			if (navigations !== asked) return;
			if (err instanceof UnauthorizedError) {
				// Sign-in returns to the same URL, so the selection on screen
				// survives the round trip through OAuth.
				signInDialog({ reason: "Sign in to ask a question.", signedOut: true });
				return;
			}
			refusal = {
				line: refusalLine(err),
				suggestions:
					err instanceof ApiError
						? ((err.payload as { suggestions?: string[] } | null)
								?.suggestions ?? [])
						: [],
			};
		} finally {
			asking = false;
		}
	}
</script>

<!-- StatsSkeleton (src/routes/stats/StatsSkeleton.svelte) draws these two
     insets while a navigation to /stats/explore is pending, and reserves the
     height of the example list. It leaves the examples out when the URL has a
     source, as this does. Update it when either inset changes. -->
<div class="flex flex-col gap-3">
	<PanelInset>
		<form class="flex flex-col gap-1.5" onsubmit={submit} aria-busy={asking}>
			<div class="flex items-center gap-2">
				<input
					class="{INPUT_CLASS} min-w-0 flex-1 text-xs text-tan disabled:opacity-50"
					type="text"
					bind:value={question}
					maxlength={ASK_QUESTION_MAX}
					disabled={asking}
					aria-label="Your question"
					aria-describedby={refusal ? "ask-refusal" : undefined}
				/>
				<button
					type="submit"
					class={ASK_BTN}
					disabled={asking || question.trim() === ""}>Ask</button
				>
			</div>
			{#if refusal}
				<p id="ask-refusal" class="text-xs text-gray-400" role="status">
					{refusal.line}
				</p>
				{#if refusal.suggestions.length > 0}
					<ul class="flex flex-col items-start gap-1 text-xs">
						{#each refusal.suggestions as selection (selection)}
							<li>{@render queryLink(selection, suggestionText(selection))}</li>
						{/each}
					</ul>
				{/if}
			{/if}
		</form>
	</PanelInset>

	{#if described === ""}
		<PanelInset label="Examples">
			<ul class="flex flex-wrap gap-x-4 gap-y-1 text-xs">
				{#each EXAMPLE_QUESTIONS as example (example.selection)}
					<li>{@render queryLink(example.selection, example.question)}</li>
				{/each}
			</ul>
		</PanelInset>
	{/if}
</div>

{#snippet queryLink(selection: string, text: string)}
	<a
		href="{resolve('/stats/explore')}?{selection}"
		data-sveltekit-noscroll
		class="text-tan hover:underline {COARSE_TAP_TARGET}">{text}</a
	>
{/snippet}
