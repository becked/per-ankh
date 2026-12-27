<script lang="ts">
	// Side-by-side timeline (owglick's "tech — turn by turn" view): one row per
	// turn anything happened, one column per player, each cell stacking that
	// turn's events. An event every player has is gray. Any other takes its
	// player's color. Hovering a shared event turns it gold in every column, and
	// hovering any event opens a panel with the turn each player reached it.
	import type { Snippet } from "svelte";
	import { Tooltip } from "bits-ui";
	import SpriteIcon from "./SpriteIcon.svelte";
	import type { TabBlock } from "./tab-blocks";
	import {
		type DetailPlayer,
		type SpriteCategory,
		ownedByPlayer,
	} from "./helpers";

	let {
		block,
		players,
		events,
		iconCategory,
		labelOf,
		ownersHeading,
		isMuted = () => false,
		headerExtra,
		mark,
		details,
	}: {
		block: TabBlock;
		// In column order.
		players: DetailPlayer[];
		// One per player and id. `id` is a zType, such as TECH_IRONWORKING.
		events: {
			player_id: number;
			nation: string | null;
			id: string;
			turn: number;
		}[];
		iconCategory: SpriteCategory;
		// eslint-disable-next-line no-unused-vars -- callback type signature
		labelOf: (id: string) => string;
		// Heads the hover panel's list of players, such as "Researched by".
		ownersHeading: string;
		// An event that stays gray whoever has it.
		// eslint-disable-next-line no-unused-vars -- callback type signature
		isMuted?: (id: string) => boolean;
		// Under a player's name in the column header, by column index.
		headerExtra?: Snippet<[number]>;
		// After an event's name in its cell.
		mark?: Snippet<[string]>;
		// Between the hover panel's title and its list of players.
		details?: Snippet<[string]>;
	} = $props();

	type Cell = {
		id: string;
		muted: boolean;
		// Every player in the game has it.
		shared: boolean;
	};

	const byPlayer = $derived(
		players.map((player) => ({
			player,
			events: ownedByPlayer(
				events,
				player,
				(e) => e.player_id,
				(e) => e.nation,
			),
		})),
	);

	// Every player who has an event and the turn they reached it, earliest first.
	const owners = $derived.by(() => {
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local, not reactive state
		const map = new Map<string, { player: DetailPlayer; turn: number }[]>();
		for (const { player, events: own } of byPlayer) {
			for (const e of own) {
				const arr = map.get(e.id) ?? [];
				arr.push({ player, turn: e.turn });
				map.set(e.id, arr);
			}
		}
		for (const arr of map.values()) arr.sort((a, b) => a.turn - b.turn);
		return map;
	});

	const rows = $derived.by(() => {
		const turns = [
			...new Set(byPlayer.flatMap((b) => b.events.map((e) => e.turn))),
		].sort((a, b) => a - b);
		return turns.map((turn) => ({
			turn,
			cells: byPlayer.map(({ events: own }) =>
				own
					.filter((e) => e.turn === turn)
					.map((e): Cell => ({
						id: e.id,
						muted: isMuted(e.id),
						shared: owners.get(e.id)?.length === players.length,
					})),
			),
		}));
	});

	// The hovered event's id. Every cell holding it lights up across columns.
	let hovered = $state<string | null>(null);
</script>

{#snippet ownersPanel(id: string)}
	<div class="min-w-[13rem] max-w-xs space-y-2 text-xs">
		<div class="flex items-center gap-1.5 font-bold text-tan">
			<SpriteIcon category={iconCategory} value={id} size={16} />
			{labelOf(id)}
		</div>
		{@render details?.(id)}
		<div class="border-t border-border-subtle pt-1.5">
			<div class="mb-1 text-[10px] uppercase tracking-wide text-gray-400">
				{ownersHeading}
			</div>
			<ul class="space-y-1">
				{#each owners.get(id) ?? [] as owner (owner.player.playerId)}
					<li class="flex items-center justify-between gap-4">
						<span
							class="inline-flex items-center gap-1.5 font-semibold"
							style="color: {owner.player.color};"
						>
							{#if owner.player.nation}
								<SpriteIcon
									category="crests"
									value={owner.player.nation}
									size={13}
									alt=""
								/>
							{/if}
							{owner.player.label}
						</span>
						<span class="whitespace-nowrap font-mono text-[10px] text-gray-400">
							T{owner.turn}
						</span>
					</li>
				{/each}
			</ul>
		</div>
	</div>
{/snippet}

<div
	data-block={block.anchor}
	class="rounded-lg p-4 lg:flex-1"
	style="background-color: rgb(var(--color-surface));"
>
	<h3 class="mb-3 text-base font-bold text-tan">{block.title}</h3>
	<div class="overflow-x-auto">
		<Tooltip.Provider delayDuration={200} disableHoverableContent>
			<!-- No max-width: fill the card. Side by side, the flex-1 half already
			     bounds it; stacked (5+ nations) it must spread across the full panel
			     rather than cram every column into a fixed 48rem. -->
			<table class="w-full text-sm">
				<thead>
					<tr>
						<th class="w-12 px-3 pb-2 text-left font-semibold text-gray-400"
							>Turn</th
						>
						{#each players as player, i (player.playerId)}
							<th class="px-3 pb-2 text-left">
								<span class="inline-flex flex-col items-start gap-0.5">
									<span
										class="inline-flex items-center gap-1.5 font-semibold"
										style="color: {player.color};"
									>
										{#if player.nation}
											<SpriteIcon
												category="crests"
												value={player.nation}
												size={15}
												alt={player.label}
											/>
										{/if}
										{player.label}
									</span>
									{@render headerExtra?.(i)}
								</span>
							</th>
						{/each}
					</tr>
				</thead>
				<tbody>
					{#each rows as row (row.turn)}
						<tr>
							<td
								class="border-t border-border-subtle px-3 py-1 align-top font-mono text-[10px] text-gray-400"
							>
								T{row.turn}
							</td>
							{#each row.cells as cell, i (players[i].playerId)}
								<td class="border-t border-border-subtle px-3 py-1 align-top">
									{#if cell.length === 0}
										<span class="text-gray-400">—</span>
									{:else}
										<div class="flex flex-col gap-0.5">
											{#each cell as c (c.id)}
												<!-- An event every player has is gray and turns gold on hover,
												     in every column. One that not everyone has takes the
												     player's color. A muted one is always gray. -->
												<Tooltip.Root>
													<Tooltip.Trigger>
														{#snippet child({ props })}
															<span
																{...props}
																class="inline-flex cursor-default items-center gap-1.5 text-xs text-gray-400 transition-colors"
																style:color={c.muted
																	? undefined
																	: c.shared
																		? hovered === c.id
																			? "rgb(var(--color-orange))"
																			: undefined
																		: players[i].color}
																role="img"
																aria-label={labelOf(c.id)}
																onmouseenter={() => (hovered = c.id)}
																onmouseleave={() => (hovered = null)}
															>
																<SpriteIcon
																	category={iconCategory}
																	value={c.id}
																	size={14}
																/>
																{labelOf(c.id)}
																{@render mark?.(c.id)}
															</span>
														{/snippet}
													</Tooltip.Trigger>
													<Tooltip.Portal>
														<Tooltip.Content
															side="top"
															sideOffset={6}
															class="z-50 rounded-lg border-2 border-surface-raised bg-blue-gray px-3 py-2.5 text-tan shadow-lg"
														>
															{@render ownersPanel(c.id)}
														</Tooltip.Content>
													</Tooltip.Portal>
												</Tooltip.Root>
											{/each}
										</div>
									{/if}
								</td>
							{/each}
						</tr>
					{/each}
				</tbody>
			</table>
		</Tooltip.Provider>
	</div>
</div>
