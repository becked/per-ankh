<script lang="ts">
	// Persistent app chrome for cloud routes. Left to right: the hieroglyph
	// wordmark, the navigation bar, the always-open search, and a right-aligned
	// cluster of upload, the avatar (a link to the viewer's profile) and the
	// hamburger menu. Auth-aware via the `user` prop.
	//
	// The bar takes the room the row has left. Its items that don't fit move
	// into the hamburger menu, last item first. Below them the menu holds the
	// account items, or Sign in when signed out, and About.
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
	import Wordmark from "$lib/ui/Wordmark.svelte";
	import { cloudApi, type UserMe } from "$lib/api-cloud";
	import { forgetSignInHint } from "$lib/auth/sign-in-hint.svelte";
	import {
		FEATURED_TOURNAMENT_LABEL,
		FEATURED_TOURNAMENT_SLUG,
	} from "$lib/tournament/featured";

	let { user }: { user: UserMe | null } = $props();

	let isMenuOpen = $state(false);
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
	const gamesHref = resolve("/games");
	const playersHref = resolve("/players");
	const statsHref = resolve("/stats");

	// The route or any route under it.
	function isWithin(routeId: RouteId | null, id: RouteId): boolean {
		return routeId === id || (routeId?.startsWith(`${id}/`) ?? false);
	}

	// The navigation bar, in its order. The hamburger menu lists the ones that
	// don't fit, in the same order. `current` marks the item for the page on
	// screen.
	//
	// `current` is matched on `page.route.id`, not on `page.url.pathname`:
	// during SSR `resolve()` returns a path relative to the page being
	// rendered, so a pathname comparison reads false on the server and the
	// current item would only show after hydration. $lib/tournament/views.ts
	// has the long version.
	const navItems = $derived.by(() => {
		const routeId = page.route.id;
		const params = page.params;
		const items: { label: string; href: string; current: boolean }[] = [
			{
				label: "Games",
				href: gamesHref,
				current: isWithin(routeId, "/games"),
			},
			{
				label: "Players",
				href: playersHref,
				current:
					routeId === "/players" ||
					routeId === "/u/[slug]" ||
					routeId === "/users/[user_id]",
			},
			{
				label: "Stats",
				href: statsHref,
				current: isWithin(routeId, "/stats"),
			},
			{
				label: FEATURED_TOURNAMENT_LABEL,
				href: tournamentHref,
				current:
					isWithin(routeId, "/tournaments/[slug]") &&
					params.slug === FEATURED_TOURNAMENT_SLUG,
			},
		];
		return items;
	});

	let navBar: HTMLElement | null = $state(null);
	// The labels of the bar's items that don't fit the row. Only the browser
	// can measure them, so the server renders the hamburger menu without them.
	let overflowLabels: string[] = $state([]);
	const menuItems = $derived(
		navItems.filter((item) => overflowLabels.includes(item.label)),
	);

	// Finds the bar's items that don't fit. The bar has already clipped them:
	// they wrapped onto its second line, which is out of view. That line
	// touches the bar's bottom edge, and IntersectionObserver counts touching
	// as intersecting, so the test is the ratio and not `isIntersecting`.
	// Reading `navItems` re-observes the items when the list changes.
	$effect(() => {
		const labels = navItems.map((item) => item.label);
		if (!navBar) return;
		const items = Array.from(navBar.children);
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- locally-scoped Set, not reactive state
		const overflowing = new Set<number>();
		const observer = new IntersectionObserver(
			(entries) => {
				for (const entry of entries) {
					const index = items.indexOf(entry.target);
					if (entry.intersectionRatio < 0.5) overflowing.add(index);
					else overflowing.delete(index);
				}
				overflowLabels = labels.filter((_, i) => overflowing.has(i));
			},
			{ root: navBar, threshold: 0.5 },
		);
		for (const item of items) observer.observe(item);
		return () => observer.disconnect();
	});

	// An entry in the hamburger menu.
	const MENU_ITEM_CLASS =
		"flex w-full items-center gap-1.5 whitespace-nowrap px-3 py-1.5 text-left text-xs text-tan transition-colors hover:bg-surface-raised";

	function toggleMenu() {
		isMenuOpen = !isMenuOpen;
	}

	function closeMenu() {
		isMenuOpen = false;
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
		if (!isMenuOpen) return;
		const target = event.target as HTMLElement;
		if (!target.closest(".menu-container")) closeMenu();
	}

	function handleKeydown(event: KeyboardEvent) {
		if (event.key !== "Escape") return;
		if (isMenuOpen) closeMenu();
		else if (isSearchOpen) isSearchOpen = false;
	}
</script>

<svelte:window onclick={handleClickOutside} onkeydown={handleKeydown} />

<header
	class="relative flex w-full shrink-0 items-center gap-2 border-b-[3px] border-black bg-blue-gray px-4 pb-2 pt-2 sm:gap-4"
>
	<!--
		Left: hieroglyph wordmark. Always routes to / — the home page is the
		front door, served to signed-in and signed-out viewers alike. Other links in the
		header take a signed-in user to their own profile.
	-->
	<Wordmark />

	<!--
		The navigation bar: the main pages, one click from every page. It takes
		the room the row has left, which keeps the right cluster pinned right.
		Every item is a page anyone can open: /stats is a page gate, so a
		signed-out visitor who opens it meets the sign-in card there.

		The bar wraps, and only its first line is in view. An item that doesn't
		fit wraps onto the second line, so the server's render already shows
		only whole items. The row gap puts the second line just past the
		bottom edge. The padding is room for a focused item's outline, and the
		negative margin keeps the items where they would be without it. The
		::before is an empty first item, one item tall, so an item too wide for
		the bar on its own also wraps, where it would otherwise show cut off.
		Its negative margin cancels the gap after it.

		Once the browser has found the items that don't fit, they are also made
		invisible. That takes them out of the tab order and the accessibility
		tree, so each link is reachable once, from the hamburger menu.
	-->
	<nav
		bind:this={navBar}
		aria-label="Main"
		class="-mx-1 flex h-9 min-w-0 flex-1 flex-wrap items-center gap-1 overflow-clip p-1 before:-mr-1 before:h-7"
	>
		<!-- eslint-disable svelte/no-navigation-without-resolve -- item.href is a resolve() result; not traceable through the array -->
		{#each navItems as item (item.label)}
			<a
				href={item.href}
				aria-current={item.current ? "page" : undefined}
				class="whitespace-nowrap px-2 py-1 text-sm font-semibold text-tan transition-colors hover:text-orange aria-[current=page]:text-orange"
				class:invisible={overflowLabels.includes(item.label)}
			>
				{item.label}
			</a>
		{/each}
		<!-- eslint-enable svelte/no-navigation-without-resolve -->
	</nav>

	<!--
		The search: players and games, always open. It keeps its width, and the
		bar gives up room instead.
	-->
	{#if user}
		<HeaderGameSearch class="w-56 flex-shrink-0 max-sm:hidden" />
	{/if}

	{#if user && isSearchOpen}
		<!-- The phone search: over the whole header row, so the field gets the
		     full width. -->
		<div
			class="absolute inset-0 z-40 flex items-center gap-2 bg-blue-gray px-4 sm:hidden"
		>
			<HeaderGameSearch class="min-w-0 flex-1" autofocus />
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
		Right: upload shortcut, the avatar, then the hamburger menu on the far
		right. Upload shows to everyone: /upload is a page gate, so a signed-out
		visitor meets the sign-in card there. The gap is the header row's own,
		so the search, Upload, avatar and menu are evenly spaced.
	-->
	<div class="flex flex-shrink-0 items-center gap-2 sm:gap-4">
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
			<ProfileLink
				userId={user.user_id}
				slug={user.slug}
				class="flex flex-shrink-0 rounded-full transition-opacity hover:opacity-80"
				title={user.display_name}
				ariaLabel="Your profile, signed in as {user.display_name}"
				onclick={closeMenu}
			>
				<img
					src={user.avatar_url}
					alt=""
					class="h-7 w-7 rounded-full border border-black"
					width="28"
					height="28"
				/>
			</ProfileLink>
		{/if}

		<!-- Hamburger menu + dropdown, anchored on the far right: the bar's
		     items that don't fit, then the account items or Sign in, and About.
		     The negative margin cancels the button's left padding and the icon's
		     3px of blank edge, so the gap is measured to the drawn lines. -->
		<div class="menu-container relative -ml-[7px] flex-shrink-0">
			<button
				class="py-2 pl-1 text-orange transition-colors hover:text-tan"
				type="button"
				onclick={toggleMenu}
				aria-expanded={isMenuOpen}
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

			{#if isMenuOpen}
				<div
					class="absolute right-0 z-50 mt-2 min-w-40 rounded border-2 border-black bg-blue-gray shadow-lg"
				>
					{#if menuItems.length > 0}
						<nav aria-label="Main">
							<!-- eslint-disable svelte/no-navigation-without-resolve -- item.href is a resolve() result; not traceable through the array -->
							{#each menuItems as item (item.label)}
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
						<div class="border-t border-black"></div>
					{/if}
					{#if user}
						<a
							href={resolve("/account")}
							class={MENU_ITEM_CLASS}
							onclick={closeMenu}
						>
							Settings
						</a>
						{#if user.is_admin}
							<a
								href={resolve("/admin")}
								class={MENU_ITEM_CLASS}
								onclick={closeMenu}
							>
								Admin
							</a>
						{/if}
					{:else}
						<DiscordLoginButton
							label="Sign in"
							avatarClass="h-4 w-4"
							class="{MENU_ITEM_CLASS} disabled:opacity-60"
						/>
					{/if}
					<button type="button" class={MENU_ITEM_CLASS} onclick={openAbout}>
						About
					</button>
					{#if user}
						<div class="border-t border-black"></div>
						<button
							type="button"
							class="{MENU_ITEM_CLASS} disabled:opacity-50"
							onclick={handleSignOut}
							disabled={signingOut}
						>
							Sign out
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
