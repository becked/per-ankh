<script lang="ts">
	// The pencil beside a game's title (GameHeader) and the popover it opens to
	// rename the game. Owner-only, which the caller gates. Click-outside and
	// Escape dismiss it. It leaves GameActions' popover classes off, so opening
	// either component's popover closes the other's.
	import { invalidateAll } from "$app/navigation";
	import { cloudApi, ApiError } from "$lib/api-cloud";
	import ControlTooltip from "$lib/game-detail/ControlTooltip.svelte";

	let {
		gameId,
		displayName,
		gameName,
	}: {
		gameId: string;
		// Owner-set title. Null falls back to the save's original name.
		displayName: string | null;
		// The save's original game_name.
		gameName: string | null;
	} = $props();

	let open = $state(false);
	let renaming = $state(false);
	let renameValue = $state("");
	let renameError = $state<string | null>(null);

	function toggle() {
		open = !open;
		if (open) {
			// Prefill with the current effective title; empty Save clears the
			// rename (null → original game_name / nation+turns derivation).
			renameValue = displayName ?? gameName ?? "";
			renameError = null;
		}
	}

	function close() {
		open = false;
		renameError = null;
	}

	async function confirmRename(value: string | null) {
		if (renaming) return;
		renaming = true;
		renameError = null;
		try {
			await cloudApi.renameGame(gameId, value);
			await invalidateAll();
			close();
		} catch (err) {
			if (err instanceof ApiError && err.status === 400) {
				renameError = err.message || "Invalid name";
				return;
			}
			renameError = err instanceof Error ? err.message : "Failed to rename";
		} finally {
			renaming = false;
		}
	}

	function submitRename() {
		const trimmed = renameValue.trim();
		confirmRename(trimmed === "" ? null : trimmed);
	}

	function handleClickOutside(event: MouseEvent) {
		if (!open) return;
		const target = event.target as HTMLElement;
		if (!target.closest(".rename-popover, .rename-trigger")) close();
	}

	function handleKeydown(event: KeyboardEvent) {
		if (event.key === "Escape" && open) close();
	}
</script>

<svelte:window onclick={handleClickOutside} onkeydown={handleKeydown} />

<!-- Below lg the popover hangs from the title row (GameHeader), because a long
     title can put the pencil at the screen's right edge. -->
<div class="flex-none lg:relative">
	<ControlTooltip
		onclick={toggle}
		disabled={renaming}
		aria-haspopup="dialog"
		aria-expanded={open}
		label="Rename"
		aria-label="Rename"
		suppressed={open}
		class="rename-trigger block p-1 text-tan transition-colors hover:text-orange disabled:opacity-50"
	>
		<!-- Inline SVG pencil; no external sprite dep. -->
		<svg
			xmlns="http://www.w3.org/2000/svg"
			viewBox="0 0 20 20"
			fill="currentColor"
			class="h-3.5 w-3.5"
			aria-hidden="true"
		>
			<path
				d="M13.586 3.586a2 2 0 1 1 2.828 2.828l-.793.793-2.828-2.828.793-.793zM11.379 5.793 4 13.172V16h2.828l7.379-7.379-2.828-2.828z"
			/>
		</svg>
	</ControlTooltip>

	{#if open}
		<!-- svelte-ignore a11y_click_events_have_key_events -->
		<div
			class="rename-popover absolute left-0 top-full z-50 mt-2 w-64 rounded border-2 border-black bg-blue-gray p-3 shadow-lg"
			role="dialog"
			tabindex="-1"
			onclick={(e) => e.stopPropagation()}
		>
			<p class="mb-2 text-xs font-semibold text-tan">Rename save</p>
			<!-- svelte-ignore a11y_autofocus -->
			<input
				type="text"
				bind:value={renameValue}
				maxlength={120}
				placeholder={gameName ?? "Save title"}
				autofocus
				disabled={renaming}
				class="w-full rounded border border-input bg-surface-raised px-2 py-1 text-sm text-tan placeholder:text-placeholder focus:border-input-focus focus:outline-none"
				onkeydown={(e) => {
					if (e.key === "Enter") submitRename();
					if (e.key === "Escape") close();
				}}
			/>
			{#if renameError}
				<p class="mt-1 text-[10px] text-orange">{renameError}</p>
			{/if}
			<div class="mt-2 flex justify-end gap-2">
				{#if displayName != null && displayName.trim() !== ""}
					<ControlTooltip
						onclick={() => confirmRename(null)}
						disabled={renaming}
						label="Clear the rename and fall back to the save's original title"
						class="mr-auto rounded border border-tan px-2 py-1 text-xs text-tan transition-colors hover:border-orange hover:text-orange disabled:opacity-50"
					>
						Reset
					</ControlTooltip>
				{/if}
				<button
					type="button"
					onclick={close}
					class="rounded border border-tan px-2 py-1 text-xs text-tan transition-colors hover:border-orange hover:text-orange"
				>
					Cancel
				</button>
				<button
					type="button"
					onclick={submitRename}
					disabled={renaming}
					class="rounded border border-orange px-2 py-1 text-xs text-orange transition-colors hover:bg-orange/10 disabled:opacity-50"
				>
					Save
				</button>
			</div>
		</div>
	{/if}
</div>
