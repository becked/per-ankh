<script lang="ts">
	// One user's guides. The owner's view is where they write: every guide of
	// theirs, drafts included and most recently edited first, each opening in
	// the editor, with "New guide" above the list. A visitor's view is the
	// published guides, newest first publish first, each opening its page.
	//
	// The page load fills exactly one of the two lists, by viewer (see
	// profile-load), lazily with the tab. The rows are raised cards in a
	// recessed (sunken) panel, matching the Videos and Screenshots tabs beside
	// it.
	import { resolve } from "$app/paths";
	import { page } from "$app/state";
	import type { OwnGuideSummary, ProfileGuide } from "$lib/api-cloud";
	import { GUIDE_DRAFTS_MAX } from "$lib/guides/content";
	import { startGuide } from "$lib/guides/start-guide";
	import { PRIMARY_BTN } from "$lib/ui/classes";
	import { formatLongDate } from "$lib/utils/formatting";

	let {
		isOwner,
		myGuides,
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
