<script lang="ts">
	// The Guides tab on /admin (issue #401): published guides a viewer has
	// reported, oldest report first, and the starred set that leads the home
	// panel. Guide text has no review queue before publication, so this is the
	// only human step.
	//
	// The Screenshots tab's shape: both lists from the page load, every control
	// disabled while one decision is in flight, and each action followed by
	// invalidateAll(), because a takedown also clears the star and the reports.
	import { invalidateAll } from "$app/navigation";
	import { resolve } from "$app/paths";
	import {
		cloudApi,
		type GuideModerationAction,
		type GuideModerationLists,
		type ModerationGuide,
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
	import { guideReportReasonLabel } from "./report-reasons";

	let { guides }: { guides: GuideModerationLists } = $props();

	let busy = $state<string | null>(null);

	const ACTION_VERB: Record<GuideModerationAction, string> = {
		takedown: "take down",
		star: "star",
		unstar: "unstar",
		resolve_reports: "dismiss the reports on",
	};

	async function act(
		guide: ModerationGuide,
		action: GuideModerationAction,
	): Promise<void> {
		if (busy !== null) return;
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
		busy = guide.guide_id;
		try {
			await cloudApi.adminModerateGuide(guide.guide_id, action);
			await invalidateAll();
		} catch (err) {
			toast.error(
				`Couldn't ${ACTION_VERB[action]} that guide: ${
					err instanceof Error ? err.message : err
				}`,
			);
		} finally {
			busy = null;
		}
	}
</script>

{#snippet card(guide: ModerationGuide)}
	<div class="border-b border-black/50 py-3 text-xs text-tan last:border-0">
		<div class="flex flex-wrap items-center gap-x-2">
			<a
				href={resolve("/guides/[slug]", { slug: guide.slug })}
				target="_blank"
				rel="noopener"
				class="text-sm font-bold text-gray-200 hover:text-orange"
			>
				{guide.title}
			</a>
			<ProfileLink
				userId={guide.author.user_id}
				slug={guide.author.slug}
				class="font-bold hover:underline {COARSE_TAP_TARGET}"
			>
				{guide.author.display_name ?? "Unknown"}
			</ProfileLink>
			<span class="text-gray-400">{formatDate(guide.first_published_at)}</span>
			{#if guide.featured}
				<span class="flex items-center gap-1 font-bold text-orange">
					<StarMark class="h-3.5 w-3.5" filled />
					On the home panel
				</span>
			{/if}
		</div>

		{#if guide.reports.length > 0}
			<ul class="mt-1 space-y-0.5">
				{#each guide.reports as report (report.reporter.user_id)}
					<li>
						<span class="font-bold"
							>{guideReportReasonLabel(report.reason)}</span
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
				onclick={() => act(guide, "takedown")}
				disabled={busy !== null}
				class={ROW_ACTION_BTN}
			>
				Take down
			</button>
			{#if guide.reports.length > 0}
				<button
					type="button"
					onclick={() => act(guide, "resolve_reports")}
					disabled={busy !== null}
					class={ROW_QUIET_ACTION_BTN}
				>
					Dismiss {guide.reports.length === 1
						? "report"
						: `${guide.reports.length} reports`}
				</button>
			{/if}
			<button
				type="button"
				onclick={() => act(guide, guide.featured ? "unstar" : "star")}
				disabled={busy !== null}
				class={ROW_QUIET_ACTION_BTN}
			>
				{guide.featured ? "Unstar" : "Star for home"}
			</button>
		</div>
	</div>
{/snippet}

<div class="space-y-4">
	<div
		class="rounded-lg p-4"
		style="background-color: rgb(var(--color-surface));"
	>
		<h3 class="mb-3 text-base font-bold text-tan">Admin — Reported guides</h3>
		<div
			class="rounded-lg p-3"
			style="background-color: rgb(var(--color-surface-raised));"
		>
			<p class="mb-3 text-xs text-tan">
				Published guides a viewer has reported. Guide text is screened on every
				publish and has no review before that, so this is where a person looks.
				A takedown deletes the guide's images, can't be undone, and resolves the
				reports that prompted it.
			</p>
			{#if guides.queue.length === 0}
				<div class="py-6 text-center text-sm text-gray-400">
					Nothing waiting on a decision.
				</div>
			{:else}
				{#each guides.queue as guide (guide.guide_id)}
					{@render card(guide)}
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
				Starred guides, newest first. They lead the home panel, ahead of the
				newest guides. Star a guide from its own page.
			</p>
			{#if guides.featured.length === 0}
				<div class="py-6 text-center text-sm text-gray-400">
					No starred guides.
				</div>
			{:else}
				{#each guides.featured as guide (guide.guide_id)}
					{@render card(guide)}
				{/each}
			{/if}
		</div>
	</div>
</div>
