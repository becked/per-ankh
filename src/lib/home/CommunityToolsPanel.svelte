<script lang="ts">
	// The other Old World tools a visitor here is likely to want.
	//
	// All of them are other people's sites rather than app routes, so every card
	// leaves per-ankh.app in a new tab — the same treatment VideoCard gives an
	// outbound watch URL.
	import { HOME_ROW_SUB } from "$lib/home/row-classes";
	import { ATLAS_BASE_URL } from "$lib/tournament/map-script-options";
	import Panel from "$lib/ui/Panel.svelte";

	// Duel Maps is the atlas the tournament map links already deep-link into, so
	// its base URL comes from there rather than being written down a second time.
	const APPS: {
		label: string;
		description: string;
		image: string;
		href: string;
	}[] = [
		{
			label: "Reference",
			description:
				"Encyclopedia and toolkit, generated from the game’s own files.",
			image: "/community-tools/reference.webp",
			href: "https://alcaras.github.io/owreference/",
		},
		{
			label: "Combat Puzzles",
			description:
				"Single-turn combat puzzles. Find the winning line within your orders.",
			image: "/community-tools/puzzles.webp",
			href: "https://owpuzzle.fly.dev/",
		},
		{
			label: "Pinacotheca",
			description: "Searchable gallery of game and mod art.",
			image: "/community-tools/art.webp",
			href: "https://becked.github.io/pinacotheca/",
		},
		{
			label: "Kithara",
			description: "Soundboard and music player for game audio.",
			image: "/community-tools/kithara.webp",
			href: "https://becked.github.io/kithara/",
		},
		{
			label: "Duel Maps",
			description: "Tournament maps, with stats, examples, and setup guides.",
			image: "/community-tools/duel-maps.webp",
			href: ATLAS_BASE_URL,
		},
		{
			label: "FFA Maps",
			description: "Maps for 10 players, ranked by fairness, with examples.",
			image: "/community-tools/ffa-maps.webp",
			href: "https://alcaras.github.io/owffaatlas/",
		},
	];
</script>

<Panel title="Community tools">
	<!-- eslint-disable svelte/no-navigation-without-resolve -- external sites, not app routes; rel guards tabnabbing + referrer leakage -->
	<div class="@container">
		<ul class="grid grid-cols-1 gap-2 @[28rem]:grid-cols-2">
			{#each APPS as app (app.href)}
				<li class="flex min-w-0">
					<a
						href={app.href}
						target="_blank"
						rel="noopener noreferrer"
						class="group flex min-w-0 flex-1 items-start gap-3 rounded-lg bg-surface-raised p-3"
					>
						<img
							src={app.image}
							alt=""
							width="288"
							height="162"
							loading="lazy"
							class="aspect-video h-auto w-24 shrink-0 rounded object-cover"
						/>
						<div class="min-w-0">
							<div class="text-base font-bold text-white group-hover:underline">
								{app.label}
							</div>
							<p class={HOME_ROW_SUB}>{app.description}</p>
						</div>
					</a>
				</li>
			{/each}
		</ul>
	</div>
	<!-- eslint-enable svelte/no-navigation-without-resolve -->
</Panel>
