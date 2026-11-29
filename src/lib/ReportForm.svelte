<script lang="ts" generics="R extends string">
	// The report form a viewer fills in on someone else's content: a question,
	// one radio row per reason, the error line, and Send / Cancel. The
	// screenshot lightbox and the guide page both render it. The caller owns
	// the state and the request, because each sends to its own endpoint and
	// answers a lapsed session its own way.
	//
	// The question is a child rather than the inset's `label`, which is the
	// uppercase marker a list of rows gets and not the voice of a question.
	import PanelInset from "$lib/ui/PanelInset.svelte";
	import RadioGroup from "$lib/ui/RadioGroup.svelte";
	import RadioItem from "$lib/ui/RadioItem.svelte";

	let {
		question,
		reasons,
		labels,
		reason = $bindable(),
		sending,
		error,
		onSend,
		onCancel,
		class: className = "",
	}: {
		question: string;
		reasons: readonly R[];
		labels: Record<R, string>;
		reason: R;
		sending: boolean;
		error: string | null;
		onSend: () => void;
		onCancel: () => void;
		// The inset's width and alignment in the caller's layout.
		class?: string;
	} = $props();
</script>

<PanelInset class={className}>
	<p class="mb-2 font-bold text-tan">{question}</p>
	<!-- value + onChange with a cast at the boundary, not bind: — bits-ui
	     RadioGroup is string-only, the shape SignupPopover already maps at. -->
	<RadioGroup
		value={reason}
		onChange={(v) => (reason = v as R)}
		disabled={sending}
		ariaLabel="Reason"
		class="space-y-1.5"
	>
		{#each reasons as r (r)}
			<label class="flex cursor-pointer items-center gap-2 text-tan">
				<RadioItem value={r} />
				<span>{labels[r]}</span>
			</label>
		{/each}
	</RadioGroup>
	{#if error}
		<p class="mt-2 font-bold text-danger">{error}</p>
	{/if}
	<div class="mt-3 flex items-center gap-2">
		<button
			type="button"
			onclick={onSend}
			disabled={sending}
			class="cursor-pointer rounded bg-orange px-3 py-1 font-bold text-white hover:bg-orange/80 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-orange"
		>
			{sending ? "Sending…" : "Send report"}
		</button>
		<button
			type="button"
			onclick={onCancel}
			class="cursor-pointer rounded px-3 py-1 font-bold text-tan hover:bg-tan-hover"
		>
			Cancel
		</button>
	</div>
</PanelInset>
