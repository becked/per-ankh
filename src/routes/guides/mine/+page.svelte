<script lang="ts">
	import { goto } from "$app/navigation";
	import { resolve } from "$app/paths";
	import { page } from "$app/state";
	import { ApiError, cloudApi, UnauthorizedError } from "$lib/api-cloud";
	import Breadcrumb from "$lib/Breadcrumb.svelte";
	import { GUIDE_DRAFTS_MAX } from "$lib/guides/content";
	import { PRIMARY_BTN } from "$lib/ui/classes";
	import Panel from "$lib/ui/Panel.svelte";
	import PanelInset from "$lib/ui/PanelInset.svelte";
	import { formatLongDate } from "$lib/utils/formatting";
	import { loginBounce } from "$lib/utils/safe-next";
	import type { PageData } from "./$types";

	let { data }: { data: PageData } = $props();

	const crumbs = [
		{ label: "Home", href: resolve("/") },
		{ label: "Your guides" },
	];

	const drafts = $derived(data.guides.filter((g) => g.published == null));
	const atDraftCap = $derived(drafts.length >= GUIDE_DRAFTS_MAX);

	let creating = $state(false);
	let error = $state<string | null>(null);

	async function create(): Promise<void> {
		if (creating) return;
		creating = true;
		error = null;
		try {
			const { guide } = await cloudApi.createGuide("");
			await goto(resolve("/guides/edit/[id]", { id: guide.guide_id }));
		} catch (err) {
			if (err instanceof UnauthorizedError) {
				// eslint-disable-next-line svelte/no-navigation-without-resolve -- dynamic next-query construction; resolve()'s branded types don't admit dynamic search strings
				await goto(loginBounce(page.url));
				return;
			}
			error = err instanceof ApiError ? err.message : "Couldn't start a guide";
		} finally {
			creating = false;
		}
	}
</script>

<main class="isolate flex flex-1 flex-col overflow-hidden">
	<div class="flex-1 overflow-y-auto px-4 pb-8 pt-4">
		<div class="mx-auto max-w-3xl">
			<div class="mb-4 flex flex-wrap items-center justify-between gap-3">
				<Breadcrumb {crumbs} />
				<button
					type="button"
					class={PRIMARY_BTN}
					disabled={creating || atDraftCap}
					onclick={create}
				>
					{creating ? "Starting…" : "New guide"}
				</button>
			</div>
			{#if error}
				<p class="mb-3 text-sm font-bold text-danger">{error}</p>
			{:else if atDraftCap}
				<p class="mb-3 text-sm text-gray-400">
					You have {GUIDE_DRAFTS_MAX} unpublished drafts. Publish or delete one to
					start another.
				</p>
			{/if}

			<Panel title="Your guides">
				{#if data.guides.length === 0}
					<p class="text-sm text-tan opacity-70">
						You haven't started a guide yet.
					</p>
				{:else}
					<ul class="space-y-2">
						{#each data.guides as guide (guide.guide_id)}
							<li>
								<PanelInset
									class="flex flex-wrap items-center justify-between gap-2"
								>
									<div class="min-w-0">
										<a
											href={resolve("/guides/edit/[id]", {
												id: guide.guide_id,
											})}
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
								</PanelInset>
							</li>
						{/each}
					</ul>
				{/if}
			</Panel>
		</div>
	</div>
</main>
