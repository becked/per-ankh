<script lang="ts">
	// Units category: how often each unit is built, then the promotions each class
	// of unit has.
	import PromotionPicksPanel from "./PromotionPicksPanel.svelte";
	import UnitsBuiltPanel from "./UnitsBuiltPanel.svelte";
	import type { ChartBundleCore } from "./types";

	let { bundle }: { bundle: ChartBundleCore } = $props();
</script>

<UnitsBuiltPanel {bundle} />
<PromotionPicksPanel {bundle} />
