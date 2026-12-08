<script lang="ts">
	// The achievements this player earned on their own seat, across the games
	// the scope row selects. Earned only: an achievement none of those games
	// earned is not listed. Cards run in the game's own catalog order
	// (achievement.xml, then the scenario overlays), which keeps related ones
	// together — the family-class wins, the difficulty wins, the cognomens.
	// Each card says how many of the games earned it and links the first of
	// them by save date. The payload loads lazily with the tab (profile-load).
	import { resolve } from "$app/paths";
	import type { EarnedAchievement } from "$lib/api-cloud";
	import SpriteIcon from "$lib/game-detail/SpriteIcon.svelte";
	import { getSpritePath } from "$lib/game-detail/helpers";
	import {
		ACHIEVEMENTS,
		type AchievementInfo,
	} from "$lib/generated/achievements";
	import {
		formatDate,
		formatEnum,
		formatGameTitle,
	} from "$lib/utils/formatting";

	let { achievements }: { achievements: EarnedAchievement[] } = $props();

	const CATALOG_ORDER = new Map(
		Object.keys(ACHIEVEMENTS).map((id, i) => [id, i]),
	);

	// An id the baked table lacks — one from a game build newer than the bake
	// — still gets a card, under its enum and the generic glyph.
	function infoFor(id: string): AchievementInfo {
		return (
			ACHIEVEMENTS[id] ?? {
				name: formatEnum(id, "ACHIEVEMENT_"),
				description: "",
				icon: "ACHIEVEMENT",
			}
		);
	}

	// The game draws each achievement with one of seven <IconName> glyphs, and
	// only ACHIEVEMENT_WIN and the generic ACHIEVEMENT are baked
	// (scripts/bake-sprites.ts). The rest take the generic one until they are.
	function iconFor(icon: string): string {
		return getSpritePath("icons", icon) != null ? icon : "ACHIEVEMENT";
	}

	const cards = $derived(
		achievements
			.map((a) => ({ ...a, info: infoFor(a.achievement) }))
			.sort(
				(a, b) =>
					(CATALOG_ORDER.get(a.achievement) ?? CATALOG_ORDER.size) -
						(CATALOG_ORDER.get(b.achievement) ?? CATALOG_ORDER.size) ||
					a.achievement.localeCompare(b.achievement),
			),
	);

	// match_id: 0 is only consulted when name, nation and turns are all
	// missing; total_turns is NOT NULL, so never. The shape the screenshot
	// gallery uses for the same D1 fields.
	function gameTitle(first: EarnedAchievement["first"]): string {
		return formatGameTitle({
			display_name: first.display_name,
			game_name: first.game_name,
			save_owner_nation: first.user_nation,
			total_turns: first.total_turns,
			match_id: 0,
		});
	}

	// What follows the first game's title: the turn the game logged it, when
	// it did (a queued id has none), and the game's save date.
	function firstDetail(first: EarnedAchievement["first"]): string {
		const parts: string[] = [];
		if (first.turn != null) parts.push(`turn ${first.turn}`);
		if (first.save_date) parts.push(formatDate(first.save_date));
		return parts.map((p) => `, ${p}`).join("");
	}
</script>

{#if cards.length === 0}
	<p class="p-8 text-center text-sm text-tan opacity-60">
		No achievements in these games.
	</p>
{:else}
	<!-- "Achievements Unlocked: " is the game's own Hall of Fame label
	     (TEXT_HOF_STATS_ACHIEVEMENTS, text-ui.xml). -->
	<p class="mb-3 text-sm text-tan opacity-90">
		Achievements Unlocked: {cards.length}
	</p>

	<ul
		class="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3 xl:@wide:grid-cols-[repeat(auto-fill,minmax(30rem,1fr))]"
	>
		{#each cards as card (card.achievement)}
			<li class="flex gap-3 rounded-lg bg-surface p-3">
				<!-- Fixed box: SpriteIcon renders nothing for a glyph that doesn't
				     resolve, and the text column must not move when one doesn't. -->
				<span class="flex h-10 w-10 flex-none items-start justify-center">
					<SpriteIcon
						category="icons"
						value={iconFor(card.info.icon)}
						size={40}
					/>
				</span>
				<div class="min-w-0 flex-1">
					<div class="text-sm font-bold text-bright">{card.info.name}</div>
					{#if card.info.description}
						<div class="text-xs text-tan opacity-80">
							{card.info.description}
						</div>
					{/if}
					<div class="mt-1.5 text-xs text-tan opacity-60">
						{card.game_count === 1 ? "1 game" : `${card.game_count} games`}
						· first in
						<a
							href={resolve("/games/[id]", { id: card.first.game_id })}
							class="text-orange transition-colors hover:text-tan"
							>{gameTitle(card.first)}</a
						>{firstDetail(card.first)}
					</div>
				</div>
			</li>
		{/each}
	</ul>
{/if}
