<script lang="ts">
	// Singleton sign-in dialog renderer (#428), mounted once in the root layout
	// beside ConfirmDialogHost and built the same way: it reads the active
	// request from the store, drives a bits-ui Dialog, and resolves the promise
	// on dismiss. The dialog's whole content is the sign-in card.
	//
	// z-[90]/[91] is the confirm dialog's layer: above the page's popovers and
	// the screenshot upload modal (z-[80]), which a 401 handler can open this
	// over. The two hosts are never open at once.
	import { Dialog } from "bits-ui";
	import SignInCard from "$lib/auth/SignInCard.svelte";
	import {
		SIGN_IN_HEADING,
		SIGNED_OUT_HEADING,
		signInRequest,
	} from "$lib/auth/sign-in";

	const open = $derived($signInRequest !== null);

	function settle(): void {
		const req = $signInRequest;
		if (!req) return;
		signInRequest.set(null);
		req.resolve();
	}
</script>

<Dialog.Root
	{open}
	onOpenChange={(o) => {
		if (!o) settle();
	}}
>
	<Dialog.Portal>
		<Dialog.Overlay class="fixed inset-0 z-[90] bg-black/70" />
		<Dialog.Content
			class="fixed left-1/2 top-1/2 z-[91] w-[calc(100vw-2rem)] max-w-sm -translate-x-1/2 -translate-y-1/2"
		>
			{#if $signInRequest}
				<SignInCard
					heading={$signInRequest.signedOut
						? SIGNED_OUT_HEADING
						: SIGN_IN_HEADING}
					reason={$signInRequest.reason}
					inDialog
				/>
			{/if}
		</Dialog.Content>
	</Dialog.Portal>
</Dialog.Root>
