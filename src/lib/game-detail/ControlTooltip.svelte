<script lang="ts">
	// A button with a one-line tooltip in the map chrome's frame. The map's tab
	// icons and the game header's controls (GameActions, GameRename) use it, in
	// place of the native title. The remaining props go to the button. Mount it
	// under a Tooltip.Provider, so moving between neighbours skips the delay.
	import { Tooltip, type TooltipTriggerProps } from "bits-ui";
	import { CHROME_PANEL_CLASS } from "./map-chrome";

	let {
		label,
		suppressed = false,
		children,
		...triggerProps
	}: Omit<TooltipTriggerProps, "child"> & {
		label: string;
		// Keeps the tooltip closed while the button's own popover is open,
		// because the two would overlap.
		suppressed?: boolean;
	} = $props();
</script>

<!-- ignoreNonKeyboardFocus: a dialog returns focus to its trigger on close,
     which would otherwise open the tooltip with no pointer on the button. -->
<Tooltip.Root disabled={suppressed} ignoreNonKeyboardFocus>
	<Tooltip.Trigger {...triggerProps}>
		{@render children?.()}
	</Tooltip.Trigger>
	<Tooltip.Portal>
		<Tooltip.Content
			side="bottom"
			sideOffset={6}
			class="z-50 px-2 py-1 text-xs font-bold text-bright {CHROME_PANEL_CLASS}"
		>
			{label}
		</Tooltip.Content>
	</Tooltip.Portal>
</Tooltip.Root>
