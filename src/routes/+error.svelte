<script lang="ts">
	import { page } from "$app/state";
	import { resolve } from "$app/paths";
	import { browser } from "$app/environment";
	import { SIGN_IN_HEADING } from "$lib/auth/sign-in";
	import SignInCard from "$lib/auth/SignInCard.svelte";
	import { skeletonFor } from "$lib/route-skeletons";
	import RouteSkeleton from "./RouteSkeleton.svelte";

	const status = $derived(page.status);
	const message = $derived(page.error?.message ?? "");

	// A 401 is a page gate (#428): the sign-in card at the requested URL, over
	// the route's skeleton, dimmed, when it has one other than the generic
	// floor. The skeletons are static, so behind the card they read as a
	// preview of the page rather than a load in progress. Every 401 comes from
	// signInRequired ($lib/utils/load-errors), which sets the reason line; the
	// fallback is the profile gate's line, which names nothing in particular.
	const signInReason = $derived(
		page.error?.signInReason ?? "Sign in to see this page.",
	);
	const skeleton = $derived(skeletonFor(page.route.id));

	// Friendly heading per status, for every status but 401. Falls through to
	// generic "Error" so uncommon codes (502, 503, ...) still render coherently.
	const heading = $derived(
		status === 404
			? "Page not found"
			: status === 403
				? "Not allowed"
				: status === 429
					? "Too many requests"
					: status >= 500
						? "Something went wrong"
						: "Error",
	);

	// Only offer "Go back" when this tab has a prior history entry —
	// fresh tabs / direct URL hits have history.length === 1 and
	// history.back() would no-op. Read on the client only.
	let canGoBack = $state(false);
	$effect(() => {
		if (browser) canGoBack = history.length > 1;
	});

	function goBack() {
		history.back();
	}
</script>

{#if status === 401}
	<main class="relative flex min-h-0 flex-1 flex-col overflow-hidden">
		{#if skeleton !== "generic"}
			<div
				class="pointer-events-none absolute inset-0 flex flex-col opacity-40"
				aria-hidden="true"
				inert
			>
				<RouteSkeleton
					key={skeleton}
					routeId={page.route.id}
					tab={page.url.searchParams.get("tab")}
					source={page.url.searchParams.get("source")}
				/>
			</div>
		{/if}
		<div class="relative flex flex-1 items-center justify-center p-4">
			<div class="w-full max-w-sm">
				<SignInCard heading={SIGN_IN_HEADING} reason={signInReason} />
			</div>
		</div>
	</main>
{:else}
	<main class="flex flex-1 items-center justify-center p-4">
		<div
			class="w-full max-w-sm rounded-lg p-4"
			style="background-color: rgb(var(--color-surface));"
		>
			<h3 class="mb-3 text-base font-bold text-tan">
				{status} — {heading}
			</h3>
			<div
				class="rounded-lg p-3"
				style="background-color: rgb(var(--color-surface-raised));"
			>
				<p class="mb-3 text-xs text-gray-400">
					{message || "The page you were looking for isn't here."}
				</p>

				<div class="flex flex-col gap-2">
					{#if canGoBack}
						<button
							type="button"
							onclick={goBack}
							class="block w-full rounded border border-brown px-3 py-1.5 text-center text-xs font-semibold text-tan transition-colors hover:bg-brown"
						>
							Go back
						</button>
					{/if}
					<a
						href={resolve("/")}
						class="block w-full rounded border border-brown px-3 py-1.5 text-center text-xs font-semibold text-tan transition-colors hover:bg-brown"
					>
						Back to home
					</a>
				</div>
			</div>
		</div>
	</main>
{/if}
