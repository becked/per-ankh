// The identity of a video everywhere it's rendered — the same key the video
// lists use for their `{#each}` and the Worker's composite primary keys. No
// `$lib` imports, so the Worker can import it.
export function videoKey(video: { platform: string; id: string }): string {
	return `${video.platform}:${video.id}`;
}
