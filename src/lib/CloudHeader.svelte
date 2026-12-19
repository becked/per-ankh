<script lang="ts">
	// Persistent app chrome for cloud routes. Left to right: the hieroglyph
	// wordmark, the navigation bar, the always-open search, and a right-aligned
	// cluster of upload and the avatar's account menu. Auth-aware via the
	// `user` prop.
	//
	// Below the `nav` breakpoint (tailwind.config.js) the bar's items no longer
	// fit the row: they leave it for the hamburger menu, which appears on the
	// far right.
	//
	// On a phone (under `sm`) the row has to fit 375px: the search folds to an
	// icon that opens it over the whole header, and Upload is hidden.

	import { afterNavigate } from "$app/navigation";
	import { resolve } from "$app/paths";
	import { page } from "$app/state";
	import type { RouteId } from "$app/types";
	import HeaderGameSearch from "$lib/users/HeaderGameSearch.svelte";
	import AboutModal from "$lib/AboutModal.svelte";
	import DiscordLoginButton from "$lib/DiscordLoginButton.svelte";
	import ProfileLink from "$lib/ProfileLink.svelte";
	import { cloudApi, type UserMe } from "$lib/api-cloud";
	import { forgetSignInHint } from "$lib/auth/sign-in-hint.svelte";
	import {
		FEATURED_TOURNAMENT_LABEL,
		FEATURED_TOURNAMENT_SLUG,
	} from "$lib/tournament/featured";
	import { profileHref } from "$lib/utils/profile-href";

	let { user }: { user: UserMe | null } = $props();

	// The one menu that is open, if any: the hamburger's or the avatar's.
	// Opening one closes the other.
	let openMenu = $state<"nav" | "account" | null>(null);
	let isAboutModalOpen = $state(false);
	let signingOut = $state(false);
	// The phone search, open over the header row.
	let isSearchOpen = $state(false);

	// Picking a result navigates, and the search has done its job.
	afterNavigate(() => {
		isSearchOpen = false;
	});

	// Upload link carries the current page as `?from=` so the upload flow's
	// Done button returns the user here rather than to a fixed default. Omit it
	// when already on /upload (nothing meaningful to return to).
	const uploadHref = $derived.by(() => {
		const base = resolve("/upload");
		if (page.url.pathname === "/upload") return base;
		const from = encodeURIComponent(page.url.pathname + page.url.search);
		return `${base}?from=${from}`;
	});

	const tournamentHref = resolve("/tournaments/[slug]", {
		slug: FEATURED_TOURNAMENT_SLUG,
	});
	const challengesHref = resolve("/challenges");
	const playersHref = resolve("/players");
	const statsHref = resolve("/stats");

	// The route or any route under it.
	function isWithin(routeId: RouteId | null, id: RouteId): boolean {
		return routeId === id || (routeId?.startsWith(`${id}/`) ?? false);
	}

	// The navigation bar, in its order. The hamburger menu lists the same
	// items in the same order. `current` marks the item for the page on
	// screen. Games is the viewer's own profile on its Games tab, and is
	// current on that profile, at either of its URLs, whatever tab is open.
	//
	// `current` is matched on `page.route.id`, not on `page.url.pathname`:
	// during SSR `resolve()` returns a path relative to the page being
	// rendered, so a pathname comparison reads false on the server and the
	// current item would only show after hydration. $lib/tournament/views.ts
	// has the long version.
	const navItems = $derived.by(() => {
		const routeId = page.route.id;
		const params = page.params;
		const items: { label: string; href: string; current: boolean }[] = [];
		if (user) {
			items.push({
				label: "Games",
				href: profileHref(user, { tab: "games" }),
				current:
					(routeId === "/u/[slug]" && params.slug === user.slug) ||
					(routeId === "/users/[user_id]" && params.user_id === user.user_id),
			});
		}
		items.push(
			{
				label: FEATURED_TOURNAMENT_LABEL,
				href: tournamentHref,
				current:
					isWithin(routeId, "/tournaments/[slug]") &&
					params.slug === FEATURED_TOURNAMENT_SLUG,
			},
			{
				label: "Challenges",
				href: challengesHref,
				current: isWithin(routeId, "/challenges"),
			},
			{
				label: "Players",
				href: playersHref,
				current: routeId === "/players",
			},
			{
				label: "Stats",
				href: statsHref,
				current: isWithin(routeId, "/stats"),
			},
		);
		return items;
	});

	// The frame of a header dropdown menu.
	const MENU_CLASS =
		"absolute right-0 z-50 mt-2 rounded border-2 border-black bg-blue-gray shadow-lg";
	// An entry in a header dropdown menu.
	const MENU_ITEM_CLASS =
		"block w-full whitespace-nowrap px-3 py-1.5 text-left text-xs text-tan transition-colors hover:bg-surface-raised";

	function toggleMenu(menu: "nav" | "account") {
		openMenu = openMenu === menu ? null : menu;
	}

	function closeMenu() {
		openMenu = null;
	}

	function openAbout() {
		closeMenu();
		isAboutModalOpen = true;
	}

	async function handleSignOut() {
		closeMenu();
		signingOut = true;
		// A deliberate sign-out forgets the returning-user hint, so the next
		// visit shows no signed-out banner.
		forgetSignInHint();
		try {
			await cloudApi.logout();
		} catch (err) {
			// Worst case the cookie is still valid server-side; the next
			// request will surface that. Don't strand the user.
			console.warn("Logout request failed:", err);
		}
		// Full page reload, not invalidateAll + goto. CloudHeader lives in
		// the layout and stays mounted across same-app navigations, so
		// `signingOut` would never reset on a soft nav. A hard reload also
		// re-runs SSR from scratch with whatever cookies the browser jar
		// actually contains, so the layout user load can't race the cookie
		// clear and render a stale signed-in header.
		window.location.assign(resolve("/"));
	}

	function handleClickOutside(event: MouseEvent) {
		if (openMenu === null) return;
		const target = event.target as HTMLElement;
		if (!target.closest(".menu-container")) closeMenu();
	}

	function handleKeydown(event: KeyboardEvent) {
		if (event.key !== "Escape") return;
		if (openMenu !== null) closeMenu();
		else if (isSearchOpen) isSearchOpen = false;
	}
</script>

<svelte:window onclick={handleClickOutside} onkeydown={handleKeydown} />

<header
	class="relative flex w-full shrink-0 items-center gap-2 border-b-[3px] border-black bg-blue-gray px-4 pb-2 pt-2 sm:gap-4"
>
	<!--
		Left: hieroglyph wordmark. Always routes to / — the home page is the
		public discovery surface (tournament + video hero, recent saves, videos)
		served to signed-in and signed-out viewers alike. Other links in the
		header take a signed-in user to their own profile.
	-->
	<a
		href={resolve("/")}
		class="flex-shrink-0 cursor-pointer transition-opacity hover:opacity-80"
		aria-label="Per Ankh — home"
	>
		<div class="border-b-2 border-orange pb-1 text-3xl font-bold text-gray-200">
			𓉑 Per Ankh
		</div>
	</a>

	<!--
		The navigation bar: the main pages, one click from every page. Below the
		`nav` breakpoint its items move into the hamburger menu. Every item is a
		page anyone can open: /stats is a page gate, so a signed-out visitor who
		opens it meets the sign-in card there.
	-->
	<nav
		aria-label="Main"
		class="flex flex-shrink-0 items-center gap-1 max-nav:hidden"
	>
		<!-- eslint-disable svelte/no-navigation-without-resolve -- item.href is a resolve() result; not traceable through the array -->
		{#each navItems as item (item.label)}
			<a
				href={item.href}
				aria-current={item.current ? "page" : undefined}
				class="whitespace-nowrap border-b-2 border-transparent px-2 py-1 text-sm font-semibold text-tan transition-colors hover:text-orange aria-[current=page]:border-orange aria-[current=page]:text-orange"
			>
				{item.label}
			</a>
		{/each}
		<!-- eslint-enable svelte/no-navigation-without-resolve -->
	</nav>

	<!--
		The search — players plus the signed-in user's own games, always open. It
		sits at the end of a flex-1 track between the bar and the right cluster
		rather than absolutely positioned, so a narrow window shrinks the gap
		instead of letting the box overlap the bar or the buttons. The track
		renders even when signed out (the search inside it does not), which is
		what keeps the right cluster pinned right for both states.
	-->
	<div class="flex flex-1 justify-end">
		{#if user}
			<HeaderGameSearch {user} class="w-56 max-sm:hidden" />
		{/if}
	</div>

	{#if user && isSearchOpen}
		<!-- The phone search: over the whole header row, so the field gets the
		     full width. -->
		<div
			class="absolute inset-0 z-40 flex items-center gap-2 bg-blue-gray px-4 sm:hidden"
		>
			<HeaderGameSearch {user} class="min-w-0 flex-1" autofocus />
			<button
				type="button"
				class="shrink-0 px-2 py-1 text-xs font-semibold text-tan transition-colors hover:text-orange"
				onclick={() => (isSearchOpen = false)}
			>
				Close
			</button>
		</div>
	{/if}

	<!--
		Right: upload shortcut, the avatar's menu or sign-in, then the hamburger
		menu on the far right below the `nav` breakpoint. Upload shows to
		everyone: /upload is a page gate, so a signed-out visitor meets the
		sign-in card there.
	-->
	<div class="flex flex-shrink-0 items-center gap-2">
		{#if user}
			<button
				type="button"
				class="inline-flex items-center rounded border border-tan p-1.5 text-tan transition-colors hover:border-orange hover:text-orange sm:hidden"
				onclick={() => (isSearchOpen = true)}
				aria-label="Search"
			>
				<svg
					xmlns="http://www.w3.org/2000/svg"
					class="h-3.5 w-3.5"
					fill="none"
					viewBox="0 0 24 24"
					stroke="currentColor"
					stroke-width="2"
					aria-hidden="true"
				>
					<path
						stroke-linecap="round"
						stroke-linejoin="round"
						d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"
					/>
				</svg>
			</button>
		{/if}
		<!-- uploadHref is built from resolve("/upload") with a sanitized ?from=
		     query that resolve()'s branded types can't express. -->
		<!-- eslint-disable svelte/no-navigation-without-resolve -->
		<a
			href={uploadHref}
			class="inline-flex items-center gap-1.5 rounded border border-tan px-2 py-1 text-xs font-semibold text-tan transition-colors hover:border-orange hover:text-orange max-sm:hidden"
			aria-label="Upload saves"
			title="Upload saves"
		>
			<svg
				xmlns="http://www.w3.org/2000/svg"
				class="h-3.5 w-3.5"
				fill="none"
				viewBox="0 0 24 24"
				stroke="currentColor"
				stroke-width="2"
				aria-hidden="true"
			>
				<path
					stroke-linecap="round"
					stroke-linejoin="round"
					d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5M7.5 7.5L12 3m0 0l4.5 4.5M12 3v13.5"
				/>
			</svg>
			<span>Upload</span>
		</a>
		<!-- eslint-enable svelte/no-navigation-without-resolve -->
		{#if user}
			<!-- The avatar opens the account menu, the same at every width. -->
			<div class="menu-container relative flex-shrink-0">
				<button
					type="button"
					class="flex rounded-full transition-opacity hover:opacity-80"
					onclick={() => toggleMenu("account")}
					aria-expanded={openMenu === "account"}
					aria-label="Account menu, signed in as {user.display_name}"
					title={user.display_name}
				>
					<img
						src={user.avatar_url}
						alt=""
						class="h-7 w-7 rounded-full border border-black"
						width="28"
						height="28"
					/>
				</button>

				{#if openMenu === "account"}
					<div class="{MENU_CLASS} w-40">
						<ProfileLink
							userId={user.user_id}
							slug={user.slug}
							class={MENU_ITEM_CLASS}
							onclick={closeMenu}
						>
							Your profile
						</ProfileLink>
						<a
							href={resolve("/account")}
							class={MENU_ITEM_CLASS}
							onclick={closeMenu}
						>
							Settings
						</a>
						{#if user.is_admin}
							<div class="border-t border-black"></div>
							<a
								href={resolve("/admin")}
								class={MENU_ITEM_CLASS}
								onclick={closeMenu}
							>
								Admin
							</a>
						{/if}
						<div class="border-t border-black"></div>
						<button type="button" class={MENU_ITEM_CLASS} onclick={openAbout}>
							About
						</button>
						<button
							type="button"
							class="{MENU_ITEM_CLASS} disabled:opacity-50"
							onclick={handleSignOut}
							disabled={signingOut}
						>
							Sign out
						</button>
					</div>
				{/if}
			</div>
		{:else}
			<!-- Signed out: About sits beside the sign-in button while the bar is
			     up, and moves into the hamburger menu with the bar's items. -->
			<button
				type="button"
				class="px-1 text-xs font-semibold text-tan transition-colors hover:text-orange max-nav:hidden"
				onclick={openAbout}
			>
				About
			</button>
			<!-- A plain sign-in button stands in for the avatar. With a
			     returning-user hint it carries the hinted avatar but keeps its
			     label: the chip has no room for a name. -->
			<DiscordLoginButton
				label="Sign in"
				showName={false}
				avatarClass="h-4 w-4"
				class="inline-flex flex-shrink-0 items-center gap-1.5 rounded border border-tan px-3 py-1 text-xs font-semibold text-tan transition-colors hover:border-orange hover:text-orange disabled:opacity-60"
			/>
		{/if}

		<!-- Hamburger menu + dropdown, anchored on the far right, below the
		     `nav` breakpoint only: it holds the bar's items, and signed out,
		     About. -->
		<div class="menu-container relative flex-shrink-0 nav:hidden">
			<button
				class="py-2 pl-2 text-orange transition-colors hover:text-tan"
				type="button"
				onclick={() => toggleMenu("nav")}
				aria-expanded={openMenu === "nav"}
				aria-label="Menu"
			>
				<svg
					xmlns="http://www.w3.org/2000/svg"
					class="h-6 w-6"
					fill="none"
					viewBox="0 0 24 24"
					stroke="currentColor"
				>
					<path
						stroke-linecap="round"
						stroke-linejoin="round"
						stroke-width="2"
						d="M4 6h16M4 12h16M4 18h16"
					/>
				</svg>
			</button>

			{#if openMenu === "nav"}
				<div class={MENU_CLASS}>
					<nav aria-label="Main">
						<!-- eslint-disable svelte/no-navigation-without-resolve -- item.href is a resolve() result; not traceable through the array -->
						{#each navItems as item (item.label)}
							<a
								href={item.href}
								aria-current={item.current ? "page" : undefined}
								class="{MENU_ITEM_CLASS} aria-[current=page]:font-semibold aria-[current=page]:text-orange"
								onclick={closeMenu}
							>
								{item.label}
							</a>
						{/each}
						<!-- eslint-enable svelte/no-navigation-without-resolve -->
					</nav>
					{#if !user}
						<div class="border-t border-black"></div>
						<button type="button" class={MENU_ITEM_CLASS} onclick={openAbout}>
							About
						</button>
					{/if}
				</div>
			{/if}
		</div>
	</div>
</header>

<AboutModal
	bind:isOpen={isAboutModalOpen}
	onClose={() => {
		isAboutModalOpen = false;
	}}
/>
