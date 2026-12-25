<script lang="ts">
	// What a viewer with no games gets in place of their latest save.
	import { resolve } from "$app/paths";
	import { PRIMARY_BTN } from "$lib/ui/classes";
</script>

<section
	class="flex items-center justify-between gap-4 rounded-lg bg-surface px-4 py-3"
>
	<h2 class="text-base font-bold text-gray-200">Upload your first save</h2>
	<a href={resolve("/upload")} class={PRIMARY_BTN}>Upload</a>
</section>
