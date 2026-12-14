<script lang="ts">
	// The sign-in card (#428). One component for the two places a signed-out
	// visitor is asked to sign in: a page gate (the root +error.svelte on a 401,
	// at the URL that was asked for) and the sign-in dialog (SignInDialogHost,
	// opened by a control or by a 401 handler). The heading and the reason line
	// are the caller's; the rest is the same everywhere.
	//
	// The provider buttons are one row, so Steam (#386) adds a second button
	// beside Discord's. With a returning-user hint the Discord button names the
	// hinted user (DiscordLoginButton) and "Not you?" sits beside it.
	import { Dialog } from "bits-ui";
	import DiscordLoginButton from "$lib/DiscordLoginButton.svelte";
	import { clearSignInHint, signInHint } from "$lib/auth/sign-in-hint.svelte";
	import DiscordMark from "$lib/ui/DiscordMark.svelte";
	import { DISCORD_SIGN_IN_BTN } from "$lib/ui/classes";

	let {
		heading,
		reason,
		inDialog = false,
	}: {
		heading: string;
		// One line naming what needs an account.
		reason: string;
		// Rendered inside SignInDialogHost: the heading and reason become the
		// dialog's title and description, and a close button joins the heading.
		inDialog?: boolean;
	} = $props();

	const hint = $derived(signInHint());

	// The orange-ruled title the app's dialogs use (ScreenshotUploadModal).
	const HEADING_CLASS =
		"border-b-2 border-orange pb-1 text-lg font-bold text-tan";
	const REASON_CLASS = "mb-4 mt-3 text-sm text-tan";
</script>

<div class="w-full rounded-lg border-2 border-black bg-surface p-5 shadow-lg">
	{#if inDialog}
		<div class="flex items-baseline justify-between gap-3">
			<Dialog.Title class={HEADING_CLASS}>{heading}</Dialog.Title>
			<Dialog.Close
				class="text-tan opacity-70 transition-colors hover:text-orange hover:opacity-100"
				aria-label="Close"
			>
				<svg
					xmlns="http://www.w3.org/2000/svg"
					class="h-5 w-5"
					fill="none"
					viewBox="0 0 24 24"
					stroke="currentColor"
					stroke-width="2"
					aria-hidden="true"
				>
					<path
						stroke-linecap="round"
						stroke-linejoin="round"
						d="M6 18L18 6M6 6l12 12"
					/>
				</svg>
			</Dialog.Close>
		</div>
		<Dialog.Description class={REASON_CLASS}>{reason}</Dialog.Description>
	{:else}
		<div class="flex">
			<h1 class={HEADING_CLASS}>{heading}</h1>
		</div>
		<p class={REASON_CLASS}>{reason}</p>
	{/if}

	<div class="flex flex-wrap items-center gap-x-3 gap-y-2">
		<DiscordLoginButton
			label="Sign in with Discord"
			class={DISCORD_SIGN_IN_BTN}
		>
			<DiscordMark class="h-5 w-5" />
		</DiscordLoginButton>
		{#if hint}
			<button
				type="button"
				onclick={clearSignInHint}
				class="text-xs text-tan underline transition-colors hover:text-orange"
			>
				Not you?
			</button>
		{/if}
	</div>

	<p class="mt-4 text-xs text-gray-400">
		For members of the Old World Discord server.
	</p>
	<p class="mt-1 text-xs text-gray-400">
		First time here? Signing in creates your account.
	</p>
</div>
