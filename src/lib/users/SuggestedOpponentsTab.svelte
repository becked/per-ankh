<script lang="ts">
	// Twelve players the profile's owner should get a close game against.
	//
	// Owner-only, and the only tab that is: the others are facts about the
	// profile (it has channels, it holds a tournament slot), this one is about
	// the viewer. The gate is not really the tab bar though — the endpoint
	// behind it is /users/me/opponents, which has no by-id form, so there is no
	// URL that serves anyone else's list.
	//
	// The model that picks them runs entirely in the Worker and this component
	// is deliberately incapable of showing a rating: the payload carries none,
	// so there is no number here to leak into a tooltip, a title attribute or a
	// sort. Everything rendered is either identity or a fact the viewer could
	// have established by opening the profile themselves. The order is the one
	// the rebuild stored — most recently active first — and says nothing about
	// rating, which is why nothing here is numbered.
	import { resolve } from "$app/paths";
	import type { RecommendedOpponents } from "$lib/api-cloud";
	import OpponentCard from "$lib/users/OpponentCard.svelte";

	let {
		suggestions,
		openToMatches,
	}: {
		suggestions: RecommendedOpponents;
		// The owner's own listing preference. Surfaced here, not only in
		// Settings, because this is where the exchange becomes visible: they are
		// reading a list they are not on.
		openToMatches: boolean;
	} = $props();

	const opponents = $derived(suggestions.opponents);
</script>

<!-- The tab bar says "Suggested"; this says what of. Only above an actual
     list: each empty state already names what the list would have been, so
     the frame there would announce players that aren't on the page. -->
{#if opponents.length > 0}
	<p class="mb-3 text-sm text-tan opacity-90">
		Players who should give you a close game.
	</p>
{/if}

{#if !openToMatches}
	<p class="mb-3 text-sm text-tan opacity-70">
		You're hidden from other players' lists —
		<a
			href={resolve("/account")}
			class="text-orange transition-colors hover:text-tan">Settings</a
		> to be listed too.
	</p>
{/if}

{#if opponents.length > 0}
	<!-- Third column at xl, not lg like the video grid: these cards are
	     horizontal, and a narrow column drops the Discord chip onto its own
	     line. That is a fair card and not a broken one, but three per row
	     reads best when it doesn't happen, and from 1333px up the column is
	     wide enough that it doesn't — on its way to the ~430px the card was
	     laid out at, back when the list was its own max-w-4xl page. At 1280
	     exactly the column is 396px and the chip does wrap, which is the case
	     OpponentCard's basis is set for. On a wide container the row fills at
	     that ~430px instead of stretching three cards across it. -->
	<div
		class="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3 xl:@wide:grid-cols-[repeat(auto-fill,minmax(27rem,1fr))]"
	>
		{#each opponents as o (o.user_id)}
			<OpponentCard opponent={o} class="bg-surface" />
		{/each}
	</div>
{:else if !suggestions.rated}
	<p class="p-8 text-center text-sm text-tan opacity-60">
		Suggestions come from your multiplayer games.
		<a
			href={resolve("/upload")}
			class="text-orange transition-colors hover:text-tan">Upload a save</a
		> of one you've played and you'll have a list.
	</p>
{:else}
	<p class="p-8 text-center text-sm text-tan opacity-60">
		Nothing to suggest right now — there's nobody else both listed and around at
		the moment.
	</p>
{/if}

<!-- The tab bar gives this tab no mark of its own, so the answer to "who else
     sees this?" lives here: under the list, in every state, because it is as
     true of an empty page as of a full one. -->
<p class="mt-4 text-right text-xs text-tan opacity-60">
	Opponent recommendations are private.
</p>
