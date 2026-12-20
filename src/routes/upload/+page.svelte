<script lang="ts">
	import { resolve } from "$app/paths";
	import BulkUploadModal from "$lib/BulkUploadModal.svelte";
	import HieroglyphParade from "$lib/HieroglyphParade.svelte";
	import type { PageData } from "./$types";

	// Every mode's context — the challenge rules, the observer slot labels,
	// the heading, the title — is resolved in +page.ts, and so is the session
	// gate.
	let { data }: { data: PageData } = $props();

	let paradeActive = $state(false);
</script>

<main class="flex-1 overflow-y-auto px-4 py-8">
	<div class="mx-auto max-w-xl">
		<HieroglyphParade active={paradeActive} />
		<h1 class="mb-8 mt-4 text-3xl font-bold text-gray-200">{data.heading}</h1>
		{#if data.challengeError}
			<p class="mb-3 text-xs text-danger">
				Couldn't load the challenge: {data.challengeError}
			</p>
		{/if}
		{#if data.tournamentError}
			<p class="mb-3 text-xs text-orange">
				Couldn't load match info: {data.tournamentError}. The upload may still
				work — proceed and the worker will validate.
			</p>
		{/if}
		<!--
			A failed challenge fetch is terminal: the modal can't score a run
			without the rules, so the error line above is the whole answer.
		-->
		{#if !data.challengeError}
			<BulkUploadModal
				onBusyChange={(busy) => (paradeActive = busy)}
				tournamentMatchId={data.tournamentMatchId}
				observerMode={data.observerMode}
				challenge={data.challenge}
				slotALabel={data.slotALabel ?? undefined}
				slotBLabel={data.slotBLabel ?? undefined}
				doneRedirect={data.tournamentMatchId && data.returnSlug
					? `${resolve("/tournaments/[slug]", { slug: data.returnSlug })}?match=${encodeURIComponent(data.tournamentMatchId)}`
					: data.challenge
						? resolve("/challenges/[number]", {
								number: String(data.challenge.number),
							})
						: (data.fromPath ?? undefined)}
			/>
		{/if}
	</div>
</main>
