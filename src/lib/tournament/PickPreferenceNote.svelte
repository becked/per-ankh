<!-- Shared pick rule note. Both Swiss divisions and the championship bracket
     store the slot listed second as each match's pick_order_winner_slot_id (see
     cloud/src/tournament/admin.ts). That player chooses pick preference or pick
     order, so the same rule line appears alongside each.
     Spacing is left to the call site since the note sits above the Swiss brackets
     but below the championship bracket. -->
<p class="flex items-center gap-1.5 text-xs text-tan opacity-70">
	<svg
		xmlns="http://www.w3.org/2000/svg"
		class="h-3.5 w-3.5 shrink-0"
		viewBox="0 0 20 20"
		fill="currentColor"
		aria-hidden="true"
	>
		<path
			fill-rule="evenodd"
			d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a1 1 0 000 2v3a1 1 0 001 1h1a1 1 0 100-2v-3a1 1 0 00-1-1H9z"
			clip-rule="evenodd"
		/>
	</svg>
	Second player listed gets the choice of pick preference or pick order
</p>
