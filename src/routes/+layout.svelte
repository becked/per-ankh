<script lang="ts">
	import "../app.css";
	import type { Snippet } from "svelte";
	import { navigating, page, updated } from "$app/state";
	import { beforeNavigate } from "$app/navigation";
	import CloudHeader from "$lib/CloudHeader.svelte";
	import SignedOutBanner from "$lib/auth/SignedOutBanner.svelte";
	import { syncSignInHint } from "$lib/auth/sign-in-hint.svelte";
	import SignInDialogHost from "$lib/auth/SignInDialogHost.svelte";
	import { syncFeatured } from "$lib/featured-videos.svelte";
	import { confirmPhoneLayout } from "$lib/ui/phone-layout.svelte";
	import { SAFE_AREA_PADDING_CLASS } from "$lib/ui/classes";
	import Toaster from "$lib/ui/Toaster.svelte";
	import ConfirmDialogHost from "$lib/ui/ConfirmDialogHost.svelte";
	import {
		DEFAULT_OG_IMAGE,
		PUBLIC_ORIGIN,
		THEME_COLOR,
		type PageMeta,
	} from "$lib/page-meta";
	import { pendingSkeleton, SKELETON_DELAY_MS } from "$lib/route-skeletons";
	import { markScrolling } from "$lib/scroll-activity";
	import SteamAwardsStrip from "$lib/SteamAwardsStrip.svelte";
	import RouteSkeleton from "./RouteSkeleton.svelte";
	import type { LayoutData } from "./$types";

	let { data, children }: { data: LayoutData; children: Snippet } = $props();

	// Cloud header is shown on every route except the OAuth callback —
	// /auth/* keeps the stripped chrome so the round-trip feels visually
	// continuous. The home page (/) now uses the full header so signed-in
	// visitors can navigate from the discovery feed back to their
	// profile, /upload, etc.
	const showCloudHeader = $derived(!page.url.pathname.startsWith("/auth/"));

	// Seed the shared featured set (empty for everyone but a site admin — see
	// +layout.ts) so every VideoCard's star knows its state. In an effect
	// because the set is module-level: populating it during SSR would carry one
	// request's state into the next.
	$effect(() => {
		syncFeatured(data.featuredVideos);
	});

	// The returning-user hint (#428): written whenever there is a user, so
	// existing sessions get one without signing in again, and read back when
	// there is none. In an effect for the same reason as the featured set: it
	// is module state, and the hint is client-only.
	$effect(() => {
		syncSignInHint(data.user);
	});

	// From here on the width picks the phone layout, not the request
	// (see phone-layout.svelte.ts).
	$effect(() => {
		confirmPhoneLayout();
	});

	// Carry a tab that was open across a deploy onto the new build. Client JS
	// is content-hashed under /_app/immutable, and a deploy replaces the asset
	// manifest — the previous build's chunks stop being served once the grace
	// window in scripts/prod/deploy/frontend.ts expires, so client-side routing
	// into a page this tab hasn't visited yet can ask for a file that is gone.
	// `updated.current` goes true once version polling (svelte.config.js) sees
	// a new /_app/version.json; from then on the next navigation goes through
	// the server instead. It latches, so this costs one full load per deploy.
	//
	// Same-route navigations are exempt. Filter and tab state sync through
	// `goto(next, { replaceState, keepFocus, noScroll })` on a dozen pages
	// (StatsView, GamesTable, ScopeRow, the tournament and profile pages), and
	// reloading the document on every filter change would discard focus and
	// scroll — the thing those options exist to preserve. The exemption does
	// let a same-route render reach the gap: a game's tabs
	// (game-detail/tab-components.svelte.ts) and the charting library
	// (echarts-deferred.svelte.ts) import on demand, so staying on a route can
	// import a module for the first time and ask for a chunk that is gone.
	//
	// Neither of those paths reaches this guard. Opening a tab is not a
	// navigation at all: the analyst view syncs the hash with the native
	// history.replaceState (GameDetailView) and the map view's lightbox only
	// sets state, so neither fires beforeNavigate. A chart's library is asked
	// for when a Chart mounts, which a same-route `goto` can do on a page
	// whose first render had no chart on it. Both cover themselves: a chunk
	// that never arrives renders a failure state offering a reload
	// (ui/ChunkFallback.svelte).
	beforeNavigate((nav) => {
		if (!updated.current || nav.willUnload || !nav.to) return;
		if (nav.to.route.id === nav.from?.route.id) return;
		location.href = nav.to.url.href;
	});

	// While a slow cross-route navigation is pending, the slot shows a skeleton
	// of the destination (#397) instead of leaving the outgoing page on screen
	// with nothing to say the click registered. Every load stays as it is: the
	// skeleton is chosen from navigating.to.route.id, which SvelteKit sets
	// before load_route runs, and navigating clears only after the new page
	// (or an error page) has rendered, so it never outlives the navigation.
	// navigating is null during SSR and hydration, so a hard load shows the
	// browser's own progress as before.
	//
	// The delay is restarted only by pending going null → non-null. A redirect
	// re-enters navigate() with a new `to`, and a superseding click replaces
	// the navigation. While the new one still leaves the page on screen,
	// pending stays non-null, so the skeleton that is up stays up, swapping to
	// the new destination's when the key changes. One that ends on the page on
	// screen clears it. No minimum hold: holding a ready page behind a skeleton
	// would make it slower.
	const pending = $derived(pendingSkeleton(navigating));
	const isPending = $derived(pending !== null);
	let delayElapsed = $state(false);
	$effect(() => {
		if (!isPending) {
			delayElapsed = false;
			return;
		}
		const timer = setTimeout(() => (delayElapsed = true), SKELETON_DELAY_MS);
		return () => clearTimeout(timer);
	});
	const skeleton = $derived(delayElapsed ? pending : null);

	// Single source of truth for OG / Twitter metadata. Pages override by
	// returning `{ meta: PageMeta }` from a nested load (their +page.ts, or a
	// +layout.ts such as the game route's); otherwise they inherit
	// DEFAULT_META from +layout.ts. Rendering once here
	// avoids duplicate <meta> tags that crawlers handle inconsistently.
	//
	// Read from `page.data` (merged parent+child, child wins), not from
	// the layout's own `data` prop (which is only LayoutData and would
	// always be DEFAULT_META, losing per-page overrides).
	const meta = $derived(page.data.meta as PageMeta);
	const ogImage = $derived(meta.image ?? DEFAULT_OG_IMAGE);
	const ogUrl = $derived(`${PUBLIC_ORIGIN}${page.url.pathname}`);
</script>

<!--
	Scrollbar activity for the whole app: capture-phase so this one handler sees
	scrolls from every container (scroll doesn't bubble). The styling itself is
	global — see the ::-webkit-scrollbar rules in src/app.css.
-->
<svelte:document onscrollcapture={markScrolling} />

<svelte:head>
	<title>{meta.title}</title>
	<meta name="description" content={meta.description} />
	<meta property="og:title" content={meta.title} />
	<meta property="og:description" content={meta.description} />
	<meta property="og:image" content={ogImage.url} />
	<!-- Dimensions let a crawler lay the embed out before the bytes land, and
	     are what tells Discord the image is wide enough for the large layout
	     rather than a thumbnail. -->
	<meta property="og:image:width" content={String(ogImage.width)} />
	<meta property="og:image:height" content={String(ogImage.height)} />
	{#if ogImage.alt}
		<meta property="og:image:alt" content={ogImage.alt} />
	{/if}
	<meta property="og:url" content={ogUrl} />
	<meta property="og:type" content="website" />
	<meta property="og:site_name" content="Per-Ankh" />
	<!-- Discord's embed accent stripe, and the browser-chrome tint on mobile.
	     One value for the whole app — see THEME_COLOR. -->
	<meta name="theme-color" content={THEME_COLOR} />
	<meta
		name="twitter:card"
		content={meta.twitterCard ?? "summary_large_image"}
	/>
	<meta name="twitter:title" content={meta.title} />
	<meta name="twitter:description" content={meta.description} />
	<meta name="twitter:image" content={ogImage.url} />
	{#if ogImage.alt}
		<meta name="twitter:image:alt" content={ogImage.alt} />
	{/if}
</svelte:head>

{#if showCloudHeader}
	<!--
		Cloud chrome: fixed-viewport flex column. CloudHeader sits at top;
		children take remaining space via flex-1. Pages either fill the
		slot (flex-1 flex-col overflow-hidden, with their own internal
		scroll) or scroll the slot directly (flex-1 overflow-y-auto).

		h-dvh rather than h-screen (100vh): a phone browser's toolbars cover
		the bottom of a 100vh box. The safe-area padding keeps the chrome clear
		of a notch and the home indicator, which app.html's viewport-fit=cover
		lets the page draw under.
	-->
	<div
		class="flex h-dvh flex-col overflow-hidden bg-blue-gray {SAFE_AREA_PADDING_CLASS}"
	>
		<CloudHeader user={data.user} />
		<SignedOutBanner user={data.user} />
		<SteamAwardsStrip />
		<!--
			The page slot. Both wrappers are flex columns, so a page that fills
			the slot with flex-1 still does.

			The outgoing page stays mounted under the skeleton, inert and covered,
			rather than unmounted with an {#if}. A navigation that supersedes the
			pending one and ends on the page still on screen keeps that page's
			component, and unmounting it would throw its state away for nothing.
			`isolate` keeps the page's own z-indexes inside it, so nothing of it
			paints over the skeleton.

			The skeleton is opaque and fades in over the page, so one that lands
			just before the new page reads as a fade rather than a flash.
		-->
		<div
			class="relative flex min-h-0 flex-1 flex-col"
			aria-busy={skeleton !== null}
		>
			<div
				class="isolate flex min-h-0 flex-1 flex-col"
				inert={skeleton !== null}
			>
				{@render children()}
			</div>
			{#if skeleton}
				<div
					class="route-skeleton absolute inset-0 flex flex-col overflow-hidden bg-blue-gray"
					aria-hidden="true"
				>
					<RouteSkeleton
						key={skeleton}
						routeId={navigating.to?.route.id ?? null}
						tab={navigating.to?.url.searchParams.get("tab") ?? null}
						source={navigating.to?.url.searchParams.get("source") ?? null}
					/>
				</div>
			{/if}
		</div>
	</div>
{:else}
	{@render children()}
{/if}

<!-- Always-on global UI hosts (portal / fixed; route-independent) -->
<Toaster />
<ConfirmDialogHost />
<SignInDialogHost />

<style>
	/* 200ms, the length of the tournament views' crossfade. Dropped under
	   reduced motion, as HieroglyphParade drops its parade. */
	.route-skeleton {
		animation: route-skeleton-in 200ms ease-out;
	}

	@keyframes route-skeleton-in {
		from {
			opacity: 0;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.route-skeleton {
			animation: none;
		}
	}
</style>
