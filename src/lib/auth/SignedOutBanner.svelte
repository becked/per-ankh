<script lang="ts">
	// The signed-out banner (#428), under the header on every page: a
	// returning-user hint with no session. Sign out clears the hint, so this
	// state comes only from an expired session or cleared cookies. Sessions have
	// a fixed 30-day TTL (cloud/src/session.ts), so a regular user meets it once
	// a month, and Discord skips its consent screen for an app the user has
	// already authorized (`prompt=none` in cloud/src/auth.ts), so signing back
	// in is one click and a redirect.
	//
	// It is also what tells a tournament participant why their schedule and
	// report controls are gone: controls that belong to a role stay hidden from
	// a signed-out viewer, because showing them to the hinted user would need
	// role matching on every surface.
	//
	// Client-only, like the hint: the server never renders it. The dismiss
	// button hides it for the rest of the browser session. Its chrome is the
	// site strip's ($lib/ui/classes), which SteamAwardsStrip shares.
	import type { UserMe } from "$lib/api-cloud";
	import DiscordLoginButton from "$lib/DiscordLoginButton.svelte";
	import { SIGNED_OUT_HEADING } from "$lib/auth/sign-in";
	import { SITE_STRIP_CLASS, SITE_STRIP_CLOSE_BTN } from "$lib/ui/classes";
	import {
		clearSignInHint,
		closeSignedOutBanner,
		signedOutBannerClosed,
		signInHint,
	} from "$lib/auth/sign-in-hint.svelte";

	let { user }: { user: UserMe | null } = $props();

	const visible = $derived(
		user === null && signInHint() !== null && !signedOutBannerClosed(),
	);
</script>

{#if visible}
	<div class="{SITE_STRIP_CLASS} flex-wrap gap-x-2 gap-y-1 text-tan">
		<span>{SIGNED_OUT_HEADING}</span>
		<!-- The hint is what makes the banner visible, so the label is always
		     "Sign in as <name>". -->
		<DiscordLoginButton
			label="Sign in"
			class="inline-flex items-center gap-1.5 font-bold text-orange hover:underline disabled:opacity-60"
		/>
		<span aria-hidden="true">·</span>
		<button
			type="button"
			onclick={clearSignInHint}
			class="transition-colors hover:text-orange hover:underline"
		>
			Not you?
		</button>
		<button
			type="button"
			class={SITE_STRIP_CLOSE_BTN}
			aria-label="Dismiss"
			onclick={closeSignedOutBanner}
		>
			×
		</button>
	</div>
{/if}
