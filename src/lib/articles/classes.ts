// The chrome an article's body sits in, shared by the published page
// (routes/articles/[slug]) and the editor's surface (ArticleEditor) so the author
// writes in the column readers see: same width, same frame, same padding, so
// the same line breaks. Class strings rather than a component because the
// editor's page is ProseMirror's own element, which only takes a class.
//
// The match popover's shape: a `surface` frame around a `surface-raised` card.

// The column every article route centres the article in.
export const ARTICLE_COLUMN_CLASS = "mx-auto max-w-4xl";

export const ARTICLE_FRAME_CLASS = "rounded-lg bg-surface p-3";

export const ARTICLE_PAGE_CLASS = "rounded-lg bg-surface-raised p-4 sm:p-6";
