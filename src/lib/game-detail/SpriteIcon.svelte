<script lang="ts">
	import { type SpriteCategory, getSpritePath } from "./helpers";

	let {
		category,
		value,
		size = 24,
		alt = "",
		glyph = false,
	}: {
		category: SpriteCategory;
		value: string;
		// Pixels, or a CSS length such as "0.85em" to scale with the text.
		size?: number | string;
		alt?: string;
		// Render the unit flag-glyph variant (units/<name>__ICON) instead of the
		// painted portrait. Only meaningful for the `units` category.
		glyph?: boolean;
	} = $props();

	let failed = $state(false);
	const spritePath = $derived(getSpritePath(category, value, { glyph }));
	const length = $derived(typeof size === "number" ? `${size}px` : size);
</script>

{#if spritePath && !failed}
	<img
		src={spritePath}
		{alt}
		class="inline-block"
		style="width: {length}; height: {length};"
		onerror={() => (failed = true)}
	/>
{/if}
