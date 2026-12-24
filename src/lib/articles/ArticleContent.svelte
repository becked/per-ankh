<script lang="ts">
	// A published article's body, rendered from its Tiptap JSON (issue #401).
	// Server-rendered with the page, with no {@html} and no Tiptap on the read
	// path: each node type in $lib/articles/content maps to one element here, so
	// only what the validator allows can reach the page. Recursive through the
	// `block` snippet.
	//
	// The look is `.article-prose` (src/app.css), shared with the editor's
	// surface so the author sees the page they are writing.
	import type {
		ArticleBlockNode,
		ArticleDoc,
		ArticleInlineNode,
		ArticleOrderedListNode,
		ArticleTextNode,
	} from "./content";

	let { doc }: { doc: ArticleDoc } = $props();

	function hasMark(node: ArticleTextNode, type: "bold" | "italic"): boolean {
		return node.marks?.some((m) => m.type === type) ?? false;
	}

	function hrefOf(node: ArticleTextNode): string | null {
		const link = node.marks?.find((m) => m.type === "link");
		return link?.type === "link" ? link.attrs.href : null;
	}

	// The list marker as CSS rather than the HTML `type` attribute, which
	// `.article-prose ol`'s list-style-type would override.
	const LIST_STYLE: Record<
		NonNullable<ArticleOrderedListNode["attrs"]["type"]>,
		string
	> = {
		"1": "decimal",
		a: "lower-alpha",
		A: "upper-alpha",
		i: "lower-roman",
		I: "upper-roman",
	};
</script>

{#snippet styled(node: ArticleTextNode)}
	{#if hasMark(node, "bold") && hasMark(node, "italic")}
		<strong><em>{node.text}</em></strong>
	{:else if hasMark(node, "bold")}
		<strong>{node.text}</strong>
	{:else if hasMark(node, "italic")}
		<em>{node.text}</em>
	{:else}
		{node.text}
	{/if}
{/snippet}

{#snippet inline(nodes: ArticleInlineNode[] | undefined)}
	{#each nodes ?? [] as node, i (i)}
		{#if node.type === "hardBreak"}
			<br />
		{:else}
			{@const href = hrefOf(node)}
			{#if href}
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- an author's link to another site; the validator allows http and https only -->
				<a {href} target="_blank" rel="nofollow ugc noopener noreferrer"
					>{@render styled(node)}</a
				>
			{:else}
				{@render styled(node)}
			{/if}
		{/if}
	{/each}
{/snippet}

{#snippet block(node: ArticleBlockNode)}
	{#if node.type === "paragraph"}
		<!-- An empty paragraph is the author's blank line. The <br> holds its
		     height, the way the editor holds it. -->
		<p>
			{#if node.content && node.content.length > 0}
				{@render inline(node.content)}
			{:else}
				<br />
			{/if}
		</p>
	{:else if node.type === "heading"}
		{#if node.attrs.level === 2}
			<h2>{@render inline(node.content)}</h2>
		{:else}
			<h3>{@render inline(node.content)}</h3>
		{/if}
	{:else if node.type === "bulletList"}
		<ul>
			{#each node.content as item, i (i)}
				<li>
					{#each item.content as child, j (j)}
						{@render block(child)}
					{/each}
				</li>
			{/each}
		</ul>
	{:else if node.type === "orderedList"}
		<ol
			start={node.attrs.start}
			style:list-style-type={node.attrs.type
				? LIST_STYLE[node.attrs.type]
				: undefined}
		>
			{#each node.content as item, i (i)}
				<li>
					{#each item.content as child, j (j)}
						{@render block(child)}
					{/each}
				</li>
			{/each}
		</ol>
	{:else if node.type === "blockquote"}
		<blockquote>
			{#each node.content as child, i (i)}
				{@render block(child)}
			{/each}
		</blockquote>
	{:else if node.type === "horizontalRule"}
		<hr />
	{:else if node.type === "image"}
		<!-- Decorative alt: the editor has no alt control, and text the gate
		     never read must not reach the page. -->
		<img
			src={node.attrs.src}
			alt=""
			width={node.attrs.width ?? undefined}
			height={node.attrs.height ?? undefined}
			loading="lazy"
			decoding="async"
		/>
	{:else if node.type === "table"}
		<!-- The wrapper the editor's table node view draws, so the two share
		     its rules in app.css. The first row is the header. -->
		<div class="tableWrapper">
			<table>
				<tbody>
					{#each node.content as row, r (r)}
						<tr>
							{#each row.content as cell, c (c)}
								<svelte:element
									this={r === 0 ? "th" : "td"}
									scope={r === 0 ? "col" : undefined}
								>
									{#each cell.content as child, i (i)}
										{@render block(child)}
									{/each}
								</svelte:element>
							{/each}
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	{/if}
{/snippet}

<div class="article-prose">
	{#each doc.content as node, i (i)}
		{@render block(node)}
	{/each}
</div>
