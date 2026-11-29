<script lang="ts">
	import { goto } from "$app/navigation";
	import { resolve } from "$app/paths";
	import { page } from "$app/state";
	import { ApiError, cloudApi, UnauthorizedError } from "$lib/api-cloud";
	import Breadcrumb from "$lib/Breadcrumb.svelte";
	import GuideContent from "$lib/guides/GuideContent.svelte";
	import { GUIDE_FRAME_CLASS, GUIDE_PAGE_CLASS } from "$lib/guides/classes";
	import {
		GUIDE_REPORT_REASON_LABELS,
		GUIDE_REPORT_REASONS,
		type GuideReportReason,
	} from "$lib/guides/report-reasons";
	import ProfileLink from "$lib/ProfileLink.svelte";
	import ReportForm from "$lib/ReportForm.svelte";
	import PlayerAvatar from "$lib/tournament/PlayerAvatar.svelte";
	import PencilMark from "$lib/ui/PencilMark.svelte";
	import StarMark from "$lib/ui/StarMark.svelte";
	import TrashMark from "$lib/ui/TrashMark.svelte";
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

	// Home › the author › this guide. A guide's parent is its author, the way
	// an uploaded game's is its uploader (GameHeader).
	const crumbs = $derived([
		{ label: "Home", href: resolve("/") },
		{ label: guide.author.display_name, href: profileHref(guide.author) },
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

	// --- Author ---
	let deleting = $state(false);

	async function remove(): Promise<void> {
		if (deleting) return;
		const ok = await confirmDialog({
			title: "Delete this guide?",
			message:
				"The guide, its page and its images are removed for good. Its address stops working.",
			confirmLabel: "Delete",
			destructive: true,
		});
		if (!ok) return;
		deleting = true;
		try {
			await cloudApi.deleteGuide(guide.guide_id);
			// eslint-disable-next-line svelte/no-navigation-without-resolve -- profileHref() returns a resolve() result; the tab is a search param on it
			await goto(`${profileHref(guide.author)}?tab=guides`);
		} catch (err) {
			if (err instanceof UnauthorizedError) {
				// eslint-disable-next-line svelte/no-navigation-without-resolve -- dynamic next-query construction; resolve()'s branded types don't admit dynamic search strings
				await goto(loginBounce(page.url));
				return;
			}
			toast.error(
				err instanceof ApiError ? err.message : "Couldn't delete the guide",
			);
		} finally {
			deleting = false;
		}
	}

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
		<div class="mx-auto max-w-3xl">
			<Breadcrumb {crumbs} class="mb-4" />
			<article class={GUIDE_FRAME_CLASS}>
				<div class={GUIDE_PAGE_CLASS}>
					<header class="mb-6">
						<h1 class="text-2xl font-bold text-gray-200 sm:text-3xl">
							{guide.title}
						</h1>
						<div class="mt-2 flex items-center justify-between gap-3 text-sm">
							<ProfileLink
								userId={guide.author.user_id}
								slug={guide.author.slug}
								class="inline-flex min-w-0 items-center gap-2 text-tan hover:text-orange"
							>
								<PlayerAvatar avatarUrl={guide.author.avatar_url} size={20} />
								<span class="truncate">{guide.author.display_name}</span>
							</ProfileLink>
							<div class="flex shrink-0 items-center gap-3">
								{#if isAuthor}
									<a
										href={resolve("/guides/edit/[id]", { id: guide.guide_id })}
										aria-label="Edit"
										title="Edit"
										class="text-tan transition-colors hover:text-orange"
									>
										<PencilMark class="block h-3.5 w-3.5" />
									</a>
									<button
										type="button"
										onclick={remove}
										disabled={deleting}
										aria-label="Delete"
										title="Delete"
										class="cursor-pointer text-red-400 transition-colors hover:text-red-300 disabled:cursor-not-allowed disabled:opacity-50"
									>
										<TrashMark class="block h-3.5 w-3.5" />
									</button>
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
								{/if}
								{#if user?.is_admin && !isAuthor}
									<!-- Not on an admin's own guide: Delete is beside it with the
									     same glyph, and an author removes their guide with that. -->
									<button
										type="button"
										onclick={takeDown}
										disabled={starring || takingDown}
										aria-label="Take down"
										title="Take down"
										class="cursor-pointer text-red-400 transition-colors hover:text-red-300 disabled:cursor-not-allowed disabled:opacity-50"
									>
										<TrashMark class="block h-3.5 w-3.5" />
									</button>
								{/if}
								{#if user && !isAuthor}
									<!-- Opens the reason form under this row. Lit while the form
									     is open and after a report is sent. -->
									<button
										type="button"
										onclick={() => {
											if (reporting) {
												reporting = false;
												return;
											}
											reportReason = "not_old_world";
											reportError = null;
											reporting = true;
										}}
										disabled={reported}
										aria-expanded={reporting}
										aria-label={reported ? "Reported" : "Report"}
										title={reported ? "Reported" : "Report"}
										class="cursor-pointer transition-colors hover:text-orange disabled:cursor-default {reported ||
										reporting
											? 'text-orange'
											: 'text-tan'}"
									>
										<svg
											xmlns="http://www.w3.org/2000/svg"
											class="block h-3.5 w-3.5"
											fill="none"
											viewBox="0 0 24 24"
											stroke="currentColor"
											stroke-width="2"
											aria-hidden="true"
										>
											<path
												stroke-linecap="round"
												stroke-linejoin="round"
												d="M3 3v1.5M3 21v-6m0 0 2.77-.693a9 9 0 0 1 6.208.682l.108.054a9 9 0 0 0 6.086.71l3.114-.732a48.524 48.524 0 0 1-.005-10.499l-3.11.732a9 9 0 0 1-6.085-.711l-.108-.054a9 9 0 0 0-6.208-.682L3 4.5M3 15V4.5"
											/>
										</svg>
									</button>
								{/if}
							</div>
						</div>
						{#if reported}
							<p class="mt-3 text-sm text-tan">
								Reported. An admin will review it.
							</p>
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
								class="mt-3 max-w-sm text-sm"
							/>
						{/if}
					</header>

					<GuideContent doc={guide.doc} />
				</div>
				<!-- Its own card in the frame, the match popover's stack of
				     sections, so the dates sit apart from the guide's text. -->
				<footer
					class="mt-3 space-y-0.5 rounded-lg bg-surface-raised px-4 py-2 text-xs text-gray-400 sm:px-6"
				>
					<p>Published {firstPublished}</p>
					{#if updated}
						<p>Updated {updated}</p>
					{/if}
				</footer>
			</article>
		</div>
	</div>
</main>
