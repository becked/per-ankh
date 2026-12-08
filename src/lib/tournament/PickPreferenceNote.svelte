<!-- Shared pick rule note. Both Swiss divisions and the championship bracket
     store the slot listed second as each match's pick_order_winner_slot_id (see
     cloud/src/tournament/admin.ts). That player chooses nation pick order or turn
     order, and the other player gets the other choice. The same rule line
     appears above each bracket.
     Spacing is left to the call site. -->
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
	Second-listed player chooses one: nation pick order (pick first or second) or turn
	order (play first or second). The other player then gets the other choice.
</p>
