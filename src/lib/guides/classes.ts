// The chrome a guide's body sits in, shared by the published page
// (routes/guides/[slug]) and the editor's surface (GuideEditor) so the author
// writes in the column readers see: same frame, same padding, so the same
// line breaks. Class strings rather than a component because the editor's
// page is ProseMirror's own element, which only takes a class.
//
// The match popover's shape: a `surface` frame around a `surface-raised` card.

export const GUIDE_FRAME_CLASS = "rounded-lg bg-surface p-3";

export const GUIDE_PAGE_CLASS = "rounded-lg bg-surface-raised p-4 sm:p-6";
