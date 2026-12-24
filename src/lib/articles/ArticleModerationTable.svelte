<script lang="ts">
	// The Articles tab on /admin (issue #401): published articles a viewer has
	// reported, oldest report first, and the starred set that leads the home
	// panel. Article text has no review queue before publication, so this is the
	// only human step.
	//
	// The Screenshots tab's shape: both lists from the page load, every control
	// disabled while one decision is in flight, and each action followed by
	// invalidateAll(), because a takedown also clears the star and the reports.
	import { invalidateAll } from "$app/navigation";
	import { resolve } from "$app/paths";
	import {
		cloudApi,
		type ArticleModerationAction,
		type ArticleModerationLists,
		type ModerationArticle,
	} from "$lib/api-cloud";
	import ProfileLink from "$lib/ProfileLink.svelte";
	import {
		COARSE_TAP_TARGET,
		ROW_ACTION_BTN,
		ROW_QUIET_ACTION_BTN,
	} from "$lib/ui/classes";
	import { confirmDialog } from "$lib/ui/confirm";
	import StarMark from "$lib/ui/StarMark.svelte";
	import { toast } from "$lib/ui/toast";
	import { formatDate } from "$lib/utils/formatting";
	import { articleReportReasonLabel } from "./report-reasons";

	let { articles }: { articles: ArticleModerationLists } = $props();

	let busy = $state<string | null>(null);

	const ACTION_VERB: Record<ArticleModerationAction, string> = {
		takedown: "take down",
		star: "star",
		unstar: "unstar",
		resolve_reports: "dismiss the reports on",
	};

	async function act(
		article: ModerationArticle,
		action: ArticleModerationAction,
	): Promise<void> {
		if (busy !== null) return;
		if (action === "takedown") {
			const ok = await confirmDialog({
				title: "Take this article down?",
				message:
					"This removes the article and deletes its images. It can't be undone, and the article is not returned to its author.",
				confirmLabel: "Take down",
				destructive: true,
			});
			if (!ok) return;
		}
		busy = article.article_id;
		try {
			await cloudApi.adminModerateArticle(article.article_id, action);
			await invalidateAll();
		} catch (err) {
			toast.error(
				`Couldn't ${ACTION_VERB[action]} that article: ${
					err instanceof Error ? err.message : err
				}`,
			);
		} finally {
			busy = null;
		}
	}
</script>

{#snippet card(article: ModerationArticle)}
	<div class="border-b border-black/50 py-3 text-xs text-tan last:border-0">
		<div class="flex flex-wrap items-center gap-x-2">
			<a
				href={resolve("/articles/[slug]", { slug: article.slug })}
				target="_blank"
				rel="noopener"
				class="text-sm font-bold text-gray-200 hover:text-orange"
			>
				{article.title}
			</a>
			<ProfileLink
				userId={article.author.user_id}
				slug={article.author.slug}
				class="font-bold hover:underline {COARSE_TAP_TARGET}"
			>
				{article.author.display_name ?? "Unknown"}
			</ProfileLink>
			<span class="text-gray-400">{formatDate(article.first_published_at)}</span
			>
			{#if article.featured}
				<span class="flex items-center gap-1 font-bold text-orange">
					<StarMark class="h-3.5 w-3.5" filled />
					On the home panel
				</span>
			{/if}
		</div>

		{#if article.reports.length > 0}
			<ul class="mt-1 space-y-0.5">
				{#each article.reports as report (report.reporter.user_id)}
					<li>
						<span class="font-bold"
							>{articleReportReasonLabel(report.reason)}</span
						>
						<span class="text-gray-400">
							— <ProfileLink
								userId={report.reporter.user_id}
								slug={report.reporter.slug}
								class="hover:underline {COARSE_TAP_TARGET}"
							>
								{report.reporter.display_name ?? "Unknown"}
							</ProfileLink>, {formatDate(report.created_at)}
						</span>
					</li>
				{/each}
			</ul>
		{/if}

		<div class="mt-2 flex flex-wrap items-center gap-2">
			<button
				type="button"
				onclick={() => act(article, "takedown")}
				disabled={busy !== null}
				class={ROW_ACTION_BTN}
			>
				Take down
			</button>
			{#if article.reports.length > 0}
				<button
					type="button"
					onclick={() => act(article, "resolve_reports")}
					disabled={busy !== null}
					class={ROW_QUIET_ACTION_BTN}
				>
					Dismiss {article.reports.length === 1
						? "report"
						: `${article.reports.length} reports`}
				</button>
			{/if}
			<button
				type="button"
				onclick={() => act(article, article.featured ? "unstar" : "star")}
				disabled={busy !== null}
				class={ROW_QUIET_ACTION_BTN}
			>
				{article.featured ? "Unstar" : "Star for home"}
			</button>
		</div>
	</div>
{/snippet}

<div class="space-y-4">
	<div
		class="rounded-lg p-4"
		style="background-color: rgb(var(--color-surface));"
	>
		<h3 class="mb-3 text-base font-bold text-tan">Admin — Reported articles</h3>
		<div
			class="rounded-lg p-3"
			style="background-color: rgb(var(--color-surface-raised));"
		>
			<p class="mb-3 text-xs text-tan">
				Published articles a viewer has reported. Article text is screened on
				every publish and has no review before that, so this is where a person
				looks. A takedown deletes the article's images, can't be undone, and
				resolves the reports that prompted it.
			</p>
			{#if articles.queue.length === 0}
				<div class="py-6 text-center text-sm text-gray-400">
					Nothing waiting on a decision.
				</div>
			{:else}
				{#each articles.queue as article (article.article_id)}
					{@render card(article)}
				{/each}
			{/if}
		</div>
	</div>

	<div
		class="rounded-lg p-4"
		style="background-color: rgb(var(--color-surface));"
	>
		<h3 class="mb-3 text-base font-bold text-tan">Admin — Home panel</h3>
		<div
			class="rounded-lg p-3"
			style="background-color: rgb(var(--color-surface-raised));"
		>
			<p class="mb-3 text-xs text-tan">
				Starred articles, newest first. They lead the home panel, ahead of the
				newest articles. Star an article from its own page.
			</p>
			{#if articles.featured.length === 0}
				<div class="py-6 text-center text-sm text-gray-400">
					No starred articles.
				</div>
			{:else}
				{#each articles.featured as article (article.article_id)}
					{@render card(article)}
				{/each}
			{/if}
		</div>
	</div>
</div>
