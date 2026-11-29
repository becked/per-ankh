<script lang="ts">
	import { goto } from "$app/navigation";
	import { resolve } from "$app/paths";
	import { page } from "$app/state";
	import { ApiError, cloudApi, UnauthorizedError } from "$lib/api-cloud";
	import Breadcrumb from "$lib/Breadcrumb.svelte";
	import GuideContent from "$lib/guides/GuideContent.svelte";
	import {
		GUIDE_REPORT_REASON_LABELS,
		GUIDE_REPORT_REASONS,
		type GuideReportReason,
	} from "$lib/guides/report-reasons";
	import ProfileLink from "$lib/ProfileLink.svelte";
	import ReportForm from "$lib/ReportForm.svelte";
	import PlayerAvatar from "$lib/tournament/PlayerAvatar.svelte";
	import StarMark from "$lib/ui/StarMark.svelte";
	import { confirmDialog } from "$lib/ui/confirm";
	import { toast } from "$lib/ui/toast";
	import { formatLongDate } from "$lib/utils/formatting";
	import { profileHref } from "$lib/utils/profile-href";
	import { loginBounce } from "$lib/utils/safe-next";
	import type { PageData } from "./$types";

	let { data }: { data: PageData } = $props();

	const guide = $derived(data.guide);
	const user = $derived(page.data.user);
	const isAuthor = $derived(user?.user_id === guide.author.user_id);

	// Home › the author › their Guides tab › this guide. A guide's parent is
	// its author, the way an uploaded game's is its uploader (GameHeader).
	// profileHref decides slug-vs-permalink; the tab is a search param on
	// whichever it picks.
	const crumbs = $derived([
		{ label: "Home", href: resolve("/") },
		{ label: guide.author.display_name, href: profileHref(guide.author) },
		{ label: "Guides", href: `${profileHref(guide.author)}?tab=guides` },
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
	// The star is here, where the guide can be read, the way a screenshot is
	// starred from its tile. The page's read is edge-cached for a minute, so
	// the control keeps its own state after a write rather than re-reading.
	// svelte-ignore state_referenced_locally
	let featured = $state(data.guide.featured);
	let starring = $state(false);
	let takingDown = $state(false);

	async function toggleStar(): Promise<void> {
		if (starring) return;
		const next = !featured;
		// Optimistic, like the screenshot star: the star fills on the press and
		// goes back on failure.
		featured = next;
		starring = true;
		try {
			await cloudApi.adminModerateGuide(
				guide.guide_id,
				next ? "star" : "unstar",
			);
		} catch (err) {
			featured = !next;
			toast.error(
				`Couldn't ${next ? "star" : "unstar"} that guide: ${
					err instanceof Error ? err.message : err
				}`,
			);
		} finally {
			starring = false;
		}
	}

	async function takeDown(): Promise<void> {
		if (takingDown) return;
		const ok = await confirmDialog({
			title: "Take this guide down?",
			message:
				"This removes the guide and deletes its images. It can't be undone, and the guide is not returned to its author.",
			confirmLabel: "Take down",
			destructive: true,
		});
		if (!ok) return;
		takingDown = true;
		try {
			await cloudApi.adminModerateGuide(guide.guide_id, "takedown");
			await goto(resolve("/"));
		} catch (err) {
			toast.error(err instanceof Error ? err.message : "That didn't work");
		} finally {
			takingDown = false;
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
			if (err instanceof UnauthorizedError) {
				// Signed out, or the session expired under the form. The bounce
				// the screenshot report takes.
				// eslint-disable-next-line svelte/no-navigation-without-resolve -- dynamic next-query construction; resolve()'s branded types don't admit dynamic search strings
				await goto(loginBounce(page.url));
				return;
			}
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
						<!-- Filled = on the home panel. The screenshot tile's star. -->
						<button
							type="button"
							onclick={toggleStar}
							disabled={starring || takingDown}
							aria-pressed={featured}
							aria-label={featured
								? "Remove from the home panel"
								: "Star for the home panel"}
							title={featured
								? "Remove from the home panel"
								: "Star for the home panel"}
							class="cursor-pointer transition-colors disabled:cursor-not-allowed disabled:opacity-50 {featured
								? 'text-orange'
								: 'text-tan'}"
						>
							<StarMark class="block h-3.5 w-3.5" filled={featured} />
						</button>
						<button
							type="button"
							class="cursor-pointer text-red-400 hover:underline disabled:opacity-50"
							disabled={starring || takingDown}
							onclick={takeDown}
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
						<ReportForm
							question="What's wrong with this guide?"
							reasons={GUIDE_REPORT_REASONS}
							labels={GUIDE_REPORT_REASON_LABELS}
							bind:reason={reportReason}
							sending={reportSending}
							error={reportError}
							onSend={sendReport}
							onCancel={() => (reporting = false)}
							class="max-w-sm"
						/>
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
