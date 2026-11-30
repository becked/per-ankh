<script lang="ts">
	// A profile before its load lands (#397): ProfilePage's card row and tab
	// panel at its proportions, with nothing from the profile in it. The root
	// layout shows it while a navigation to a profile is pending. It mirrors
	// ProfilePage, so a change to that page's outline belongs here too.
	import {
		isProfileTab,
		PROFILE_TAB_LABELS,
		PROFILE_TABS,
		type ProfileTab,
	} from "$lib/users/profile-tabs";

	// The pending navigation's ?tab=.
	let { tab }: { tab: string | null } = $props();

	// Every profile's bar has these three. The rest depend on the profile
	// (buildProfilePage), so the skeleton draws one of them only when it is
	// the tab being asked for. A bare URL lights Overview. That is where a
	// profile opens, except a tournament participant with no saves, who opens
	// on Tournaments.
	const ALWAYS: ProfileTab[] = ["overview", "games", "stats"];
	const lit = $derived<ProfileTab>(
		tab != null && isProfileTab(tab) ? tab : "overview",
	);
	const tabs = $derived(
		PROFILE_TABS.filter((t) => ALWAYS.includes(t) || t === lit),
	);
</script>

<div class="flex-1 overflow-hidden px-4 pb-8 pt-4">
	<div class="mx-auto max-w-screen-2xl">
		<!-- Profile card: avatar and name, the four all-time stat boxes, the
		     scope selector at the right. -->
		<div class="mb-4 flex flex-wrap items-center gap-x-6 gap-y-3">
			<div class="flex items-center gap-3">
				<span class="h-10 w-10 rounded-full border-2 border-black bg-surface"
				></span>
				<span class="h-5 w-40 rounded bg-surface"></span>
			</div>
			<div class="flex flex-wrap gap-2">
				{#each Array.from({ length: 4 }, (_, i) => i) as i (i)}
					<span class="h-10 w-[88px] rounded bg-surface"></span>
				{/each}
			</div>
			<span class="ml-auto h-7 w-36 rounded bg-surface"></span>
		</div>

		<div class="rounded-lg bg-surface-raised p-4">
			<div
				class="mb-4 flex w-fit flex-wrap items-center gap-1 rounded-lg border border-surface bg-surface-sunken p-2 shadow-lg"
			>
				{#each tabs as t (t)}
					<span
						class="rounded px-3 py-1.5 text-sm font-bold text-tan {t === lit
							? 'bg-surface-raised'
							: 'bg-surface'}">{PROFILE_TAB_LABELS[t]}</span
					>
				{/each}
			</div>
			<div class="h-96 rounded-lg bg-surface"></div>
		</div>
	</div>
</div>
