<script lang="ts">
	// The Discord OAuth round-trip, as a button. Every sign-in button in the app
	// is one of these: the header's compact chip, the home hero's blurple call to
	// action, the sign-in card's (SignInCard, on a page gate and in the sign-in
	// dialog) and the signed-out banner's. So the handler and its
	// redirecting/error state live here instead of being copied into each.
	// Callers bring their own styling via `class` and any leading icon as
	// children.
	//
	// The returning-user hint ($lib/auth/sign-in-hint) is read here too, so every
	// button names the hinted user the same way: the avatar in place of the
	// leading icon, and "Sign in as <name>" in place of the label. The header
	// chip has no room for a name and keeps its label (`showName`). The label
	// names the hinted user, but Discord signs in whichever account its own
	// session holds. The two differ only on a shared browser, where "Not you?"
	// clears the hint.
	//
	// `next` returns the viewer to the page they launched from, so this works on
	// every route the header rides on, not just home.
	import type { Snippet } from "svelte";
	import { page } from "$app/state";
	import { cloudApi, ApiError } from "$lib/api-cloud";
	import { signInHint } from "$lib/auth/sign-in-hint.svelte";
	import { resolveLoginNext } from "$lib/utils/safe-next";

	let {
		label,
		class: className = "",
		showName = true,
		avatarClass = "h-5 w-5",
		children,
	}: {
		// The label without a hint.
		label: string;
		class?: string;
		// False keeps `label` when there is a hint: the header chip.
		showName?: boolean;
		// The hinted avatar's size, matched to the caller's type size.
		avatarClass?: string;
		// Rendered ahead of the label without a hint: the Discord logo. The
		// header's chip passes none.
		children?: Snippet;
	} = $props();

	const hint = $derived(signInHint());

	let signingIn = $state(false);
	let loginError = $state<string | null>(null);

	async function handleSignIn() {
		signingIn = true;
		loginError = null;
		try {
			const redirectUri = `${window.location.origin}/auth/callback`;
			const next = resolveLoginNext(page.url);
			const { authorize_url } = await cloudApi.discordStart(redirectUri, next);
			window.location.href = authorize_url;
		} catch (err) {
			signingIn = false;
			loginError =
				err instanceof ApiError
					? `${err.code ?? err.status}: ${err.message}`
					: err instanceof Error
						? err.message
						: "Sign-in failed";
		}
	}
</script>

<!-- A failed OAuth start leaves the button pressable, so the error rides along
     as the tooltip rather than earning layout of its own. -->
<button
	type="button"
	onclick={handleSignIn}
	disabled={signingIn}
	class={className}
	title={loginError ?? undefined}
>
	{#if hint}
		<img
			src={hint.avatar_url}
			alt=""
			class="{avatarClass} flex-none rounded-full border border-black"
		/>
	{:else}
		{@render children?.()}
	{/if}
	{signingIn
		? "Redirecting…"
		: hint && showName
			? `Sign in as ${hint.display_name}`
			: label}
</button>
