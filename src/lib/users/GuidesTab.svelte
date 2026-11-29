<script lang="ts">
	// One user's guides. The owner's view is where they write: every guide of
	// theirs, drafts included and most recently edited first, each opening in
	// the editor, with "New guide" above the list. A draft is deleted from its
	// card here, since it has no page; a published guide is deleted from its
	// page. A visitor's view is the published guides, newest first publish
	// first, each opening its page.
	//
	// The page load fills exactly one of the two lists, by viewer (see
	// profile-load), lazily with the tab. The rows are raised cards in a
	// recessed (sunken) panel, matching the Videos and Screenshots tabs beside
	// it.
	import { goto } from "$app/navigation";
	import { resolve } from "$app/paths";
	import { page } from "$app/state";
	import {
		ApiError,
		cloudApi,
		UnauthorizedError,
		type OwnGuideSummary,
		type ProfileGuide,
	} from "$lib/api-cloud";
	import { GUIDE_DRAFTS_MAX } from "$lib/guides/content";
	import { startGuide } from "$lib/guides/start-guide";
	import { PRIMARY_BTN } from "$lib/ui/classes";
	import { confirmDialog } from "$lib/ui/confirm";
	import TrashMark from "$lib/ui/TrashMark.svelte";
	import { formatLongDate } from "$lib/utils/formatting";
	import { loginBounce } from "$lib/utils/safe-next";

	let {
		isOwner,
		myGuides = $bindable(),
		guides,
	}: {
		isOwner: boolean;
		myGuides: OwnGuideSummary[];
		guides: ProfileGuide[];
	} = $props();

	const drafts = $derived(myGuides.filter((g) => g.published == null));
	const atDraftCap = $derived(drafts.length >= GUIDE_DRAFTS_MAX);

	let creating = $state(false);
	let error = $state<string | null>(null);

	async function create(): Promise<void> {
		if (creating) return;
		creating = true;
		error = null;
		try {
			error = await startGuide(page.url);
		} finally {
			creating = false;
		}
	}

	async function removeDraft(draft: OwnGuideSummary): Promise<void> {
		const ok = await confirmDialog({
			title: "Delete this guide?",
			message: "The draft and its images are removed for good.",
			confirmLabel: "Delete",
			destructive: true,
		});
		if (!ok) return;

		error = null;
		// Optimistic, as the screenshot gallery's delete: off the list now, back
		// at its own index if the request fails.
		const index = myGuides.findIndex((g) => g.guide_id === draft.guide_id);
		if (index === -1) return;
		myGuides = myGuides.filter((g) => g.guide_id !== draft.guide_id);

		try {
			await cloudApi.deleteGuide(draft.guide_id);
		} catch (err) {
			myGuides = [...myGuides.slice(0, index), draft, ...myGuides.slice(index)];
			if (err instanceof UnauthorizedError) {
				// eslint-disable-next-line svelte/no-navigation-without-resolve -- dynamic next-query construction; resolve()'s branded types don't admit dynamic search strings
				await goto(loginBounce(page.url));
				return;
			}
			error =
				err instanceof ApiError ? err.message : "Couldn't delete the guide";
		}
	}
</script>

<div
	class="rounded-lg p-4"
	style="background-color: rgb(var(--color-surface-sunken));"
>
	{#if isOwner}
		<div class="mb-3 flex flex-wrap items-center justify-end gap-3">
			{#if error}
				<p class="text-sm font-bold text-danger">{error}</p>
			{:else if atDraftCap}
				<p class="text-sm text-gray-400">
					You have {GUIDE_DRAFTS_MAX} unpublished drafts. Publish or delete one to
					start another.
				</p>
			{/if}
			<button
				type="button"
				class={PRIMARY_BTN}
				disabled={creating || atDraftCap}
				onclick={create}
			>
				{creating ? "Starting…" : "New guide"}
			</button>
		</div>
		{#if myGuides.length === 0}
			<div class="py-8 text-center text-sm text-gray-400">
				You haven't started a guide yet.
			</div>
		{:else}
			<ul class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
				{#each myGuides as guide (guide.guide_id)}
					<li
						class="flex h-full flex-wrap items-center justify-between gap-2 rounded-lg bg-surface-raised p-3"
					>
						<div class="min-w-0">
							<a
								href={resolve("/guides/edit/[id]", { id: guide.guide_id })}
								class="font-bold text-gray-200 hover:text-orange"
							>
								{guide.title || "Untitled guide"}
							</a>
							<p class="text-xs text-gray-400">
								{#if guide.published}
									Published {formatLongDate(
										guide.published.published_at,
										"UTC",
									)}{guide.has_unpublished_changes
										? " · unpublished changes"
										: ""}
								{:else}
									Draft · edited {formatLongDate(guide.updated_at, "UTC")}
								{/if}
							</p>
						</div>
						{#if guide.published && guide.slug}
							<a
								href={resolve("/guides/[slug]", { slug: guide.slug })}
								class="text-sm text-orange hover:underline"
							>
								View
							</a>
						{:else if !guide.published}
							<button
								type="button"
								onclick={() => removeDraft(guide)}
								aria-label="Delete"
								title="Delete"
								class="cursor-pointer text-red-400 transition-colors hover:text-red-300"
							>
								<TrashMark class="block h-3.5 w-3.5" />
							</button>
						{/if}
					</li>
				{/each}
			</ul>
		{/if}
	{:else if guides.length === 0}
		<div class="py-8 text-center text-sm text-gray-400">No guides.</div>
	{:else}
		<ul class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
			{#each guides as guide (guide.guide_id)}
				<li class="h-full rounded-lg bg-surface-raised p-3">
					<a
						href={resolve("/guides/[slug]", { slug: guide.slug })}
						class="font-bold text-gray-200 hover:text-orange"
					>
						{guide.title}
					</a>
					<p class="text-xs text-gray-400">
						Published {formatLongDate(guide.first_published_at, "UTC")}
					</p>
				</li>
			{/each}
		</ul>
	{/if}
</div>
