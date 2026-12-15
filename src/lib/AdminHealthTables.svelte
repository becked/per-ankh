<script lang="ts">
	// The admin Health tab (issue #461): 5xx responses and refused downloads,
	// which otherwise take a hand-run query against prod. Read-only. The rows
	// come from the page load, already ordered by the 7-day count.
	import { resolve } from "$app/paths";
	import type { AdminHealth, AdminHealthRefusedDownload } from "$lib/api-cloud";
	import { formatGameTitle } from "$lib/utils/formatting";

	let { health }: { health: AdminHealth } = $props();

	function gameTitle(
		game: NonNullable<AdminHealthRefusedDownload["game"]>,
	): string {
		// match_id: 0 is only consulted when name, nation and turns are all
		// missing, the shape the screenshot moderation table uses.
		return formatGameTitle({
			display_name: game.display_name,
			game_name: game.game_name,
			save_owner_nation: game.user_nation,
			total_turns: game.total_turns,
			match_id: 0,
		});
	}
</script>

<div class="space-y-4">
	<div
		class="rounded-lg p-4"
		style="background-color: rgb(var(--color-surface));"
	>
		<h3 class="mb-3 text-base font-bold text-tan">Admin — Server errors</h3>
		<div
			class="rounded-lg p-3"
			style="background-color: rgb(var(--color-surface-raised));"
		>
			<p class="mb-3 text-xs text-tan">
				Responses with a 5xx status, by route, status and error code. A row with
				no error code is an exception no handler caught, or a response from
				before error codes were recorded.
			</p>
			{#if health.server_errors.length === 0}
				<div class="py-6 text-center text-sm text-gray-400">
					No 5xx responses in the last 7 days.
				</div>
			{:else}
				<table class="w-full text-left text-xs text-tan">
					<thead>
						<tr class="border-b border-black">
							<th class="py-1.5 pr-2 font-bold">Route</th>
							<th class="py-1.5 pr-2 text-right font-bold">24 hours</th>
							<th class="py-1.5 text-right font-bold">7 days</th>
						</tr>
					</thead>
					<tbody>
						{#each health.server_errors as row (`${row.route} ${row.status} ${row.error_code}`)}
							<tr class="border-b border-black/50 last:border-0">
								<td class="py-1.5 pr-2">
									<div class="break-all">{row.route}</div>
									<div class="text-gray-400">
										{row.error_code === null
											? `${row.status}, no error code`
											: `${row.status} ${row.error_code}`}
									</div>
								</td>
								<td class="py-1.5 pr-2 text-right tabular-nums">
									{row.last_24h}
								</td>
								<td class="py-1.5 text-right tabular-nums">{row.last_7d}</td>
							</tr>
						{/each}
					</tbody>
				</table>
			{/if}
		</div>
	</div>

	<div
		class="rounded-lg p-4"
		style="background-color: rgb(var(--color-surface));"
	>
		<h3 class="mb-3 text-base font-bold text-tan">Admin — Refused downloads</h3>
		<div
			class="rounded-lg p-3"
			style="background-color: rgb(var(--color-surface-raised));"
		>
			<p class="mb-3 text-xs text-tan">
				Save and challenge map downloads the server refused, by game or
				challenge. <code class="text-orange">SAVE_UNREADABLE</code> means the stored
				ZIP could not be read to blank its players' email addresses, so nothing was
				sent.
			</p>
			{#if health.refused_downloads.length === 0}
				<div class="py-6 text-center text-sm text-gray-400">
					No refused downloads in the last 7 days.
				</div>
			{:else}
				<table class="w-full text-left text-xs text-tan">
					<thead>
						<tr class="border-b border-black">
							<th class="py-1.5 pr-2 font-bold">Download</th>
							<th class="py-1.5 pr-2 text-right font-bold">24 hours</th>
							<th class="py-1.5 text-right font-bold">7 days</th>
						</tr>
					</thead>
					<tbody>
						{#each health.refused_downloads as row (`${row.game_id} ${row.challenge_id} ${row.refused}`)}
							<tr class="border-b border-black/50 last:border-0">
								<td class="py-1.5 pr-2">
									{#if row.game_id !== null}
										{#if row.game}
											<a
												href={resolve("/games/[id]", { id: row.game_id })}
												class="hover:underline"
											>
												{gameTitle(row.game)}
											</a>
										{:else}
											<span class="text-gray-400"
												>Deleted game {row.game_id}</span
											>
										{/if}
									{:else if row.challenge}
										<a
											href={resolve("/challenges/[number]", {
												number: String(row.challenge.number),
											})}
											class="hover:underline"
										>
											Challenge #{row.challenge.number}: {row.challenge.title}
										</a>
									{:else}
										<span class="text-gray-400"
											>Deleted challenge {row.challenge_id}</span
										>
									{/if}
									<div class="text-gray-400">{row.refused}</div>
								</td>
								<td class="py-1.5 pr-2 text-right tabular-nums">
									{row.last_24h}
								</td>
								<td class="py-1.5 text-right tabular-nums">{row.last_7d}</td>
							</tr>
						{/each}
					</tbody>
				</table>
			{/if}
		</div>
	</div>
</div>
