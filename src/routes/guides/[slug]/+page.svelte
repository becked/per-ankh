<script lang="ts">
	import { goto } from "$app/navigation";
	import { resolve } from "$app/paths";
	import { page } from "$app/state";
	import {
		ApiError,
		cloudApi,
		type GuideModerationAction,
	} from "$lib/api-cloud";
	import Breadcrumb from "$lib/Breadcrumb.svelte";
	import GuideContent from "$lib/guides/GuideContent.svelte";
	import {
		GUIDE_REPORT_REASON_LABELS,
		GUIDE_REPORT_REASONS,
		type GuideReportReason,
	} from "$lib/guides/report-reasons";
	import ProfileLink from "$lib/ProfileLink.svelte";
	import PlayerAvatar from "$lib/tournament/PlayerAvatar.svelte";
	import PanelInset from "$lib/ui/PanelInset.svelte";
	import RadioGroup from "$lib/ui/RadioGroup.svelte";
	import RadioItem from "$lib/ui/RadioItem.svelte";
	import { confirmDialog } from "$lib/ui/confirm";
	import { toast } from "$lib/ui/toast";
	import { formatLongDate } from "$lib/utils/formatting";
	import type { PageData } from "./$types";

	let { data }: { data: PageData } = $props();

	const guide = $derived(data.guide);
	const user = $derived(page.data.user);
	const isAuthor = $derived(user?.user_id === guide.author.user_id);

	const crumbs = $derived([
		{ label: "Home", href: resolve("/") },
		{ label: guide.title },
	]);

	// UTC, like every other date this server-rendered page could print: the
	// server renders on UTC, so any other clock would flip on hydration.
	const firstPublished = $derived(
		formatLongDate(guide.first_published_at, "UTC"),
	);
	const updated = $derived(
		guide.published_at !== guide.first_published_at
			? formatLongDate(guide.published_at, "UTC")
			: null,
	);

	// --- Site admin ---
	// Featuring is done here, where the guide can be read, the way a
	// screenshot is starred from its tile. The page's read is edge-cached for a
	// minute, so the control keeps its own state after a write rather than
	// re-reading.
	// svelte-ignore state_referenced_locally
	let featured = $state(data.guide.featured);
	let moderating = $state(false);

	async function moderate(action: GuideModerationAction): Promise<void> {
		if (moderating) return;
		if (action === "takedown") {
			const ok = await confirmDialog({
				title: "Take this guide down?",
				message:
					"This removes the guide and deletes its images. It can't be undone, and the guide is not returned to its author.",
				confirmLabel: "Take down",
				destructive: true,
			});
			if (!ok) return;
		}
		moderating = true;
		try {
			await cloudApi.adminModerateGuide(guide.guide_id, action);
			if (action === "takedown") {
				await goto(resolve("/"));
				return;
			}
			featured = action === "feature";
		} catch (err) {
			toast.error(err instanceof Error ? err.message : "That didn't work");
		} finally {
			moderating = false;
		}
	}

	// --- Report ---
	// Signed-in viewers other than the author. Not persisted: a reload shows
	// the control again, and the endpoint holds a reporter to one open report
	// per guide.
	let reporting = $state(false);
	let reportReason = $state<GuideReportReason>("not_old_world");
	let reportSending = $state(false);
	let reported = $state(false);
	let reportError = $state<string | null>(null);

	async function sendReport(): Promise<void> {
		if (reportSending) return;
		reportSending = true;
		reportError = null;
		try {
			await cloudApi.reportGuide(guide.guide_id, reportReason);
			reported = true;
			reporting = false;
		} catch (err) {
			reportError =
				err instanceof ApiError ? err.message : "Couldn't send that report";
		} finally {
			reportSending = false;
		}
	}
</script>

<main class="isolate flex flex-1 flex-col overflow-hidden">
	<div class="flex-1 overflow-y-auto px-4 pb-8 pt-4">
		<article class="mx-auto max-w-3xl">
			<Breadcrumb {crumbs} class="mb-4" />
			<header class="mb-6">
				<h1 class="text-2xl font-bold text-gray-200 sm:text-3xl">
					{guide.title}
				</h1>
				<div
					class="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-gray-400"
				>
					<ProfileLink
						userId={guide.author.user_id}
						slug={guide.author.slug}
						class="inline-flex items-center gap-2 text-tan hover:text-orange"
					>
						<PlayerAvatar avatarUrl={guide.author.avatar_url} size={20} />
						{guide.author.display_name}
					</ProfileLink>
					<span>Published {firstPublished}</span>
					{#if updated}
						<span>Updated {updated}</span>
					{/if}
					{#if isAuthor}
						<a
							href={resolve("/guides/edit/[id]", { id: guide.guide_id })}
							class="text-orange hover:underline"
						>
							Edit
						</a>
					{/if}
					{#if user?.is_admin}
						<button
							type="button"
							class="cursor-pointer text-orange hover:underline disabled:opacity-50"
							disabled={moderating}
							onclick={() => moderate(featured ? "unfeature" : "feature")}
						>
							{featured ? "Unfeature" : "Feature on home"}
						</button>
						<button
							type="button"
							class="cursor-pointer text-red-400 hover:underline disabled:opacity-50"
							disabled={moderating}
							onclick={() => moderate("takedown")}
						>
							Take down
						</button>
					{/if}
				</div>
			</header>

			<GuideContent doc={guide.doc} />

			{#if user && !isAuthor}
				<footer class="mt-10 text-sm">
					{#if reported}
						<p class="text-tan">Reported. An admin will review it.</p>
					{:else if reporting}
						<PanelInset class="max-w-sm">
							<p class="mb-2 font-bold text-tan">
								What's wrong with this guide?
							</p>
							<RadioGroup
								value={reportReason}
								onChange={(v) => (reportReason = v as GuideReportReason)}
								disabled={reportSending}
								ariaLabel="Reason"
								class="space-y-1.5"
							>
								{#each GUIDE_REPORT_REASONS as reason (reason)}
									<label
										class="flex cursor-pointer items-center gap-2 text-tan"
									>
										<RadioItem value={reason} />
										<span>{GUIDE_REPORT_REASON_LABELS[reason]}</span>
									</label>
								{/each}
							</RadioGroup>
							{#if reportError}
								<p class="mt-2 font-bold text-danger">{reportError}</p>
							{/if}
							<div class="mt-3 flex items-center gap-2">
								<button
									type="button"
									onclick={sendReport}
									disabled={reportSending}
									class="cursor-pointer rounded bg-orange px-3 py-1 font-bold text-white hover:bg-orange/80 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-orange"
								>
									{reportSending ? "Sending…" : "Send report"}
								</button>
								<button
									type="button"
									onclick={() => (reporting = false)}
									class="cursor-pointer rounded px-3 py-1 font-bold text-tan hover:bg-tan-hover"
								>
									Cancel
								</button>
							</div>
						</PanelInset>
					{:else}
						<button
							type="button"
							onclick={() => {
								reportReason = "not_old_world";
								reportError = null;
								reporting = true;
							}}
							class="cursor-pointer rounded px-3 py-1 font-bold text-tan hover:bg-tan-hover hover:text-orange"
						>
							Report
						</button>
					{/if}
				</footer>
			{/if}
		</article>
	</div>
</main>
