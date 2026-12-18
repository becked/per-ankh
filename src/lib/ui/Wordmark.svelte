<script lang="ts">
	import { resolve } from "$app/paths";
</script>

<!-- The hieroglyph wordmark, linking home. CloudHeader and the auth callback's
     stripped header both render it. -->
<a
	href={resolve("/")}
	class="flex-shrink-0 cursor-pointer transition-opacity hover:opacity-80"
	aria-label="Per Ankh — home"
>
	<div class="border-b-2 border-orange pb-1 text-3xl font-bold text-gray-200">
		𓉑 Per Ankh
	</div>
</a>
