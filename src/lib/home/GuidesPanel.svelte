<script lang="ts">
	// The home page's guides (issue #401): admin-featured guides first, then
	// the newest by first publish, in the order GET /v1/guides returns them.
	//
	// Signed in, the panel is also where a new guide starts, so it shows even
	// when nothing is published yet. Signed out with nothing to read, the
	// caller drops it, the way the screenshot strip drops. An author's own
	// guides, drafts included, are on their profile's Guides tab.
	import { resolve } from "$app/paths";
	import { page } from "$app/state";
	import type { HomeGuide } from "$lib/api-cloud";
	import { startGuide } from "$lib/guides/start-guide";
	import ProfileLink from "$lib/ProfileLink.svelte";
	import PlayerAvatar from "$lib/tournament/PlayerAvatar.svelte";
	import Panel from "$lib/ui/Panel.svelte";
	import PanelInset from "$lib/ui/PanelInset.svelte";

	let {
		guides,
		signedIn,
		class: className = "",
	}: { guides: HomeGuide[]; signedIn: boolean; class?: string } = $props();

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

<Panel title="Guides" class={className}>
	{#if guides.length === 0}
		<p class="text-sm text-tan opacity-70">
			No guides have been published yet.
		</p>
	{:else}
		<ul class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
			{#each guides as guide (guide.guide_id)}
				<li>
					<PanelInset class="flex h-full flex-col">
						<a
							href={resolve("/guides/[slug]", { slug: guide.slug })}
							class="font-bold text-gray-200 hover:text-orange"
						>
							{guide.title}
						</a>
						<span class="mt-1 flex text-xs text-tan">
							<ProfileLink
								userId={guide.author.user_id}
								slug={guide.author.slug}
								class="flex items-center gap-1.5 hover:text-orange"
							>
								<PlayerAvatar avatarUrl={guide.author.avatar_url} size={16} />
								{guide.author.display_name}
							</ProfileLink>
						</span>
						{#if guide.excerpt}
							<p class="mt-2 line-clamp-3 text-sm text-gray-400">
								{guide.excerpt}
							</p>
						{/if}
					</PanelInset>
				</li>
			{/each}
		</ul>
	{/if}
	{#if signedIn}
		<div class="mt-3 flex flex-wrap items-center justify-end gap-3">
			{#if error}
				<p class="text-sm font-bold text-danger">{error}</p>
			{/if}
			<button
				type="button"
				class="cursor-pointer text-sm font-semibold text-orange hover:underline disabled:cursor-not-allowed disabled:opacity-50"
				disabled={creating}
				onclick={create}
			>
				{creating ? "Starting…" : "New guide"}
			</button>
		</div>
	{/if}
</Panel>
