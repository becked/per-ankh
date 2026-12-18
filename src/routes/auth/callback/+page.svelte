<script lang="ts">
	import { onMount } from "svelte";
	import { goto, invalidateAll } from "$app/navigation";
	import { resolve } from "$app/paths";
	import { cloudApi, ApiError } from "$lib/api-cloud";
	import { safeNext } from "$lib/utils/safe-next";
	import DiscordMark from "$lib/ui/DiscordMark.svelte";
	import Wordmark from "$lib/ui/Wordmark.svelte";
	import { DISCORD_SIGN_IN_BTN } from "$lib/ui/classes";

	// Defaults to the Old World server's vanity invite, which has no expiry
	// (issue #486). Staging builds override it, because staging's gate checks a
	// test server (scripts/lib/environments.ts).
	const DISCORD_INVITE_URL = (import.meta.env.VITE_DISCORD_INVITE_URL ??
		"https://discord.com/invite/old-world-703016545953251379") as string;

	type Status =
		| { kind: "loading" }
		| { kind: "success"; displayName: string }
		| { kind: "error"; message: string; code: string | null };

	let status = $state<Status>({ kind: "loading" });

	onMount(async () => {
		const params = new URLSearchParams(window.location.search);
		const code = params.get("code");
		const state = params.get("state");
		const oauthError = params.get("error");

		if (oauthError) {
			const desc = params.get("error_description") ?? oauthError;
			status = { kind: "error", message: `Discord: ${desc}`, code: null };
			return;
		}
		if (!code || !state) {
			status = {
				kind: "error",
				message: "Missing code or state in callback URL",
				code: null,
			};
			return;
		}

		const redirectUri = `${window.location.origin}/auth/callback`;
		try {
			const me = await cloudApi.discordCallback(code, state, redirectUri);
			status = { kind: "success", displayName: me.display_name };
			// Use the server-validated `next` from OAuthPending. safeNext is
			// defense-in-depth in case the worker is from before the field
			// was introduced and `next` comes back undefined.
			const target = safeNext(me.next);
			// invalidateAll() reruns the root +layout.ts user load so
			// CloudHeader picks up the freshly-set session and renders the
			// signed-in menu. Without this, goto() does a client-side nav
			// that skips the layout load, leaving data.user stuck at the
			// null value captured before the OAuth callback completed.
			setTimeout(async () => {
				await invalidateAll();
				// eslint-disable-next-line svelte/no-navigation-without-resolve -- target is server- and client-validated via safeNext(); resolve()'s branded route types don't admit dynamic paths
				await goto(target, { replaceState: true });
			}, 500);
		} catch (err) {
			const message =
				err instanceof ApiError
					? err.message
					: err instanceof Error
						? err.message
						: "Sign-in failed";
			const code = err instanceof ApiError ? err.code : null;
			status = { kind: "error", message, code };
		}
	});
</script>

<div class="flex min-h-screen flex-col bg-blue-gray">
	<!--
		Stripped-down header for the auth flow: just the centered wordmark,
		no hamburger / search. Matches / so the OAuth round-trip feels
		visually continuous. The wordmark links home as CloudHeader's does,
		because the NOT_GUILD_MEMBER view has no other way back into the app.
	-->
	<header
		class="flex w-full shrink-0 items-center justify-center border-b-[3px] border-black bg-blue-gray px-4 pb-2 pt-2"
	>
		<Wordmark />
	</header>

	<div class="flex flex-1 items-center justify-center p-4">
		<div
			class="w-full max-w-sm rounded-lg p-4"
			style="background-color: rgb(var(--color-surface));"
		>
			<h3 class="mb-3 text-base font-bold text-tan">Sign in</h3>
			<!-- Nothing below the heading until the callback answers: the page
			     shows no in-progress line. -->
			{#if status.kind !== "loading"}
				<div
					class="rounded-lg p-3"
					style="background-color: rgb(var(--color-surface-raised));"
				>
					{#if status.kind === "success"}
						<p class="text-xs text-tan">
							Signed in as
							<span class="font-bold">{status.displayName}</span>.
						</p>
						<p class="mt-1 text-xs text-gray-400">Redirecting…</p>
					{:else if status.code === "NOT_GUILD_MEMBER"}
						<!-- The Worker's Old World Discord gate (cloud/src/discord-guild.ts).
						     Not a failure to retry: the fix is joining the server. -->
						<p class="text-xs font-bold text-tan">
							Old World Discord members only
						</p>
						<p class="mt-2 text-xs text-gray-400">
							Per-Ankh is open to members of the Old World Discord server. Join
							the server, then sign in again.
						</p>
						<!-- eslint-disable svelte/no-navigation-without-resolve -- external site, not an app route -->
						<a
							href={DISCORD_INVITE_URL}
							target="_blank"
							rel="noopener noreferrer"
							class="mt-3 {DISCORD_SIGN_IN_BTN}"
						>
							<DiscordMark class="h-5 w-5" />
							Join the Old World Discord
						</a>
						<!-- eslint-enable svelte/no-navigation-without-resolve -->
					{:else}
						<p class="text-xs font-bold text-red-400">Sign-in failed</p>
						<p class="mt-2 break-words text-xs text-gray-400">
							{status.message}
						</p>
						<a
							href={resolve("/")}
							class="mt-3 inline-block rounded bg-brown px-3 py-1 text-xs text-tan hover:bg-orange"
						>
							Try again
						</a>
					{/if}
				</div>
			{/if}
		</div>
	</div>
</div>
