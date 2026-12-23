<script lang="ts">
	// Sends one of the Discord bot's daily posts now. The label reports the
	// result for a moment, the way CopyButton's does; a failure is a toast.
	import { cloudApi, type DiscordPostKind } from "$lib/api-cloud";
	import { runAction } from "$lib/tournament/async-action";

	let {
		tournamentId,
		kind,
		title,
	}: {
		tournamentId: string;
		kind: DiscordPostKind;
		title: string;
	} = $props();

	let busy = $state(false);
	let outcome = $state<string | null>(null);

	async function post() {
		const result = await runAction(
			() => cloudApi.postToDiscord(tournamentId, kind),
			{ setBusy: (b) => (busy = b), refresh: false },
		);
		if (result === null) return;
		outcome = result.sent > 0 ? "Posted" : "Nothing to post";
		setTimeout(() => (outcome = null), 2500);
	}
</script>

<button
	type="button"
	class="inline-flex items-center justify-center whitespace-nowrap rounded border border-surface px-2 py-1 text-xs text-tan transition-colors hover:bg-surface-hover hover:text-orange disabled:opacity-50"
	{title}
	disabled={busy}
	onclick={post}
>
	<span aria-live="polite"
		>{busy ? "Posting…" : (outcome ?? "Post to Discord")}</span
	>
</button>
