<script lang="ts">
	// Persistent app chrome for cloud routes. Three tracks: the hieroglyph
	// wordmark on the left, the always-open search centered between them,
	// and a right-aligned cluster of upload, avatar, and the hamburger menu
	// (far right). Auth-aware via the `user` prop.
	//
	// On a phone (under `sm`) the row has to fit 375px: the search folds to an
	// icon that opens it over the whole header, and Upload drops its label.

	import { afterNavigate } from "$app/navigation";
	import { resolve } from "$app/paths";
	import { page } from "$app/state";
	import HeaderGameSearch from "$lib/users/HeaderGameSearch.svelte";
	import AboutModal from "$lib/AboutModal.svelte";
	import DiscordLoginButton from "$lib/DiscordLoginButton.svelte";
	import ProfileLink from "$lib/ProfileLink.svelte";
	import { cloudApi, type UserMe } from "$lib/api-cloud";
	import { forgetSignInHint } from "$lib/auth/sign-in-hint.svelte";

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
		public discovery surface (tournament + video hero, recent saves, videos)
		served to signed-in and signed-out viewers alike. Signed-in users can
		still jump to their own profile via the hamburger menu.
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
		Center: the search — players plus the signed-in user's own games,
		always open. It sits in a flex-1 track between the two fixed-width
		clusters rather than absolutely positioned, so a narrow window shrinks
		the gap instead of letting the box overlap the wordmark or the buttons.
		The track renders even when signed out (the search inside it does not),
		which is what keeps the right cluster pinned right for both states.
	-->
	<div class="flex flex-1 justify-center">
		{#if user}
			<HeaderGameSearch {user} class="w-72 max-sm:hidden" />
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
		Right: upload shortcut, avatar/sign-in, then the hamburger menu on the
		far right. Upload shows to everyone: /upload is a page gate, so a
		signed-out visitor meets the sign-in card there.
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
			class="inline-flex items-center gap-1.5 rounded border border-tan px-2 py-1 text-xs font-semibold text-tan transition-colors hover:border-orange hover:text-orange"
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
			<span class="max-sm:hidden">Upload</span>
		</a>
		<!-- eslint-enable svelte/no-navigation-without-resolve -->
		{#if user}
			<!-- Avatar (profile link) — the only way into your own profile from
			     the header. -->
			<ProfileLink
				userId={user.user_id}
				slug={user.slug}
				class="flex-shrink-0"
				ariaLabel="Your profile"
				title="Your profile"
			>
				<img
					src={user.avatar_url}
					alt=""
					class="h-7 w-7 rounded-full border border-black transition-opacity hover:opacity-80"
					width="28"
					height="28"
				/>
			</ProfileLink>
		{:else}
			<!-- Signed out: a plain sign-in button stands in for the avatar. With a
			     returning-user hint it carries the hinted avatar but keeps its
			     label: the chip has no room for a name. -->
			<DiscordLoginButton
				label="Sign in"
				showName={false}
				avatarClass="h-4 w-4"
				class="inline-flex flex-shrink-0 items-center gap-1.5 rounded border border-tan px-3 py-1 text-xs font-semibold text-tan transition-colors hover:border-orange hover:text-orange disabled:opacity-60"
			/>
		{/if}

		<!-- Hamburger menu + dropdown, anchored on the far right. -->
		<div class="menu-container relative flex-shrink-0">
			<button
				class="py-2 pl-2 text-orange transition-colors hover:text-tan"
				type="button"
				onclick={toggleMenu}
				aria-label={user ? `Menu — signed in as ${user.display_name}` : "Menu"}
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
					class="absolute right-0 z-50 mt-2 w-40 rounded border-2 border-black bg-blue-gray shadow-lg"
				>
					<!--
						The destinations lead the menu, the same in both states: /players,
						/challenges and /tournaments are public, and /stats is a page gate,
						so a signed-out visitor who opens it meets the sign-in card there. The roster gives a
						signed-out viewer reading a shared game or a profile a way to it that
						is not a trip back to the home page for its button. The dividers keep
						the destinations reading as destinations rather than account actions,
						and the first two are ordered as the home page's action cluster orders
						them: the roster of players, then the corpus they played.
					-->
					<a
						href={resolve("/players")}
						class="block w-full px-3 py-1.5 text-left text-xs text-tan transition-colors hover:bg-surface-raised"
						onclick={closeMenu}
					>
						Players
					</a>
					<a
						href={resolve("/challenges")}
						class="block w-full px-3 py-1.5 text-left text-xs text-tan transition-colors hover:bg-surface-raised"
						onclick={closeMenu}
					>
						Challenges
					</a>
					<a
						href={resolve("/tournaments")}
						class="block w-full px-3 py-1.5 text-left text-xs text-tan transition-colors hover:bg-surface-raised"
						onclick={closeMenu}
					>
						Tournaments
					</a>
					<div class="border-t border-black"></div>
					<a
						href={resolve("/stats")}
						class="block w-full px-3 py-1.5 text-left text-xs text-tan transition-colors hover:bg-surface-raised"
						onclick={closeMenu}
					>
						Global Stats
					</a>
					<div class="border-t border-black"></div>
					{#if user}
						<a
							href={resolve("/account")}
							class="block w-full px-3 py-1.5 text-left text-xs text-tan transition-colors hover:bg-surface-raised"
							onclick={closeMenu}
						>
							Settings
						</a>
						{#if user.is_admin}
							<div class="border-t border-black"></div>
							<a
								href={resolve("/admin")}
								class="block w-full px-3 py-1.5 text-left text-xs text-tan transition-colors hover:bg-surface-raised"
								onclick={closeMenu}
							>
								Admin
							</a>
						{/if}
					{/if}
					<button
						class="w-full px-3 py-1.5 text-left text-xs text-tan transition-colors hover:bg-surface-raised"
						type="button"
						onclick={openAbout}
					>
						About
					</button>
					{#if user}
						<button
							class="w-full px-3 py-1.5 text-left text-xs text-tan transition-colors hover:bg-surface-raised disabled:opacity-50"
							type="button"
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
