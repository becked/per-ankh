// The class strings the app's surfaces share: buttons and inputs in the dark
// scheme the game-detail tabs use, and the two table families at the foot of
// the file. The buttons are tan text on dark surfaces, with two exceptions:
// DESTRUCTIVE_BTN is red, and ASK_BTN is filled orange with white text. Each
// says why beside it. One place so the create page, the challenge page, the
// upload modal and the tournament settings popover can't drift.

export const PRIMARY_BTN =
	"rounded bg-surface-raised px-4 py-2 text-sm font-bold text-tan transition-colors hover:bg-surface-raised-hover disabled:cursor-not-allowed disabled:opacity-50";

// PRIMARY_BTN on the sunken step, for a surface whose own background is
// PRIMARY_BTN's raised one and would show no fill: the profile Articles tab's
// New article.
export const PRIMARY_SUNKEN_BTN =
	"rounded bg-surface-sunken px-4 py-2 text-sm font-bold text-tan transition-colors hover:bg-surface-sunken-hover disabled:cursor-not-allowed disabled:opacity-50";

export const SECONDARY_BTN =
	"whitespace-nowrap rounded border border-tan px-3 py-1.5 text-xs text-tan transition-colors hover:border-orange hover:text-orange disabled:opacity-50";

// A small outlined button with an icon before its label, such as a match's
// Schedule and the Upload save beside it on home.
export const ICON_LABEL_BTN =
	"inline-flex items-center gap-1.5 rounded border border-input px-2.5 py-1 text-xs text-tan transition-colors hover:border-orange hover:text-orange";

// The outlined red button an irreversible action gets — deleting a challenge
// or a tournament. A brighter red than `--color-danger`, which app.css
// defines as the eliminate/loss status colour.
export const DESTRUCTIVE_BTN =
	"whitespace-nowrap rounded border border-red-400 px-3 py-1.5 text-xs text-red-400 transition-colors hover:bg-red-400 hover:text-black disabled:opacity-50";

// PRIMARY_BTN's shape filled with --color-brown, the colour the confirm
// dialog's destructive action uses: an irreversible action in a button group
// with a PRIMARY_BTN, at the same size. The article editor's Delete, in the
// group with Publish.
export const DESTRUCTIVE_FILLED_BTN =
	"rounded bg-brown px-4 py-2 text-sm font-bold text-tan transition-colors hover:bg-brown/80 disabled:cursor-not-allowed disabled:opacity-50";

// A link or button in a dense row, at least 24px tall under a touch pointer
// (#454). A mouse keeps the row's density. Used by dense rows across the
// app, such as the match rows' profile, map and stream links;
// `git grep -n 'COARSE_TAP_TARGET'` finds the others.
export const COARSE_TAP_TARGET =
	"pointer-coarse:inline-flex pointer-coarse:min-h-6 pointer-coarse:items-center";

export const INPUT_CLASS =
	"rounded border border-input bg-surface-raised p-1.5 focus:border-input-focus focus:outline-none";

// PRIMARY_BTN's surface at the size a control inside a row of inputs takes:
// same ramp and same hover step, smaller padding and type, and no bold. Here
// beside it so the two move together when the ramp does.
export const COMPACT_BTN =
	"rounded bg-surface-raised px-2 py-1 text-xs text-tan transition-colors hover:bg-surface-raised-hover disabled:opacity-40";

// The button that runs a question on /stats/explore. The query builder's Ask
// and the plain-language question's Ask both use it, so the two read as the
// same action.
export const ASK_BTN =
	"rounded bg-orange px-3 py-1.5 text-xs font-bold text-white transition-colors hover:bg-orange/80 disabled:opacity-40";

// The Discord call to action: a button that takes the user to Discord, such as
// signing in or joining the Old World Discord. Discord's own blurple, the one
// colour the palette can't express, because the button leads to Discord.
export const DISCORD_SIGN_IN_BTN =
	"inline-flex items-center gap-2 rounded-md bg-[#5865F2] px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#4752c4] disabled:opacity-60";

// The two buttons a row of a list or table acts with: the filled orange one for
// the row's main action, and the quiet outlined one for the rest. The
// moderation queues and the featured-video tables use them.
export const ROW_ACTION_BTN =
	"cursor-pointer rounded bg-orange px-2 py-0.5 text-xs font-bold text-white hover:bg-orange/80 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-orange";

export const ROW_QUIET_ACTION_BTN =
	"cursor-pointer rounded border border-black bg-surface px-2 py-0.5 text-xs font-bold text-tan hover:bg-tan-hover disabled:cursor-not-allowed disabled:opacity-50";

// The heading of a sunken panel on a profile tab that holds more than one: the
// Tournaments tab's Matches and Casts, and the Articles tab's Drafts and
// Published.
export const PROFILE_PANEL_HEADING_CLASS =
	"mb-3 text-sm font-bold uppercase tracking-wide text-tan";

// A sunken tray floating over the surface below it. The caller sets the gap
// between its items. TAB_BAR_CLASS is this tray under a Tabs.List. Game
// detail's analysis view puts its Find row and its tabs in one, and
// GameHeader's challenge-link and reparse notices sit in it at gap-3.
export const SUNKEN_TRAY_CLASS =
	"mb-4 flex w-fit flex-wrap items-center rounded-lg border border-surface bg-surface-sunken p-2 shadow-lg";

// The chip bar a Tabs.List sits in. StatsView's categories, the profile's
// tabs, the tournament stats tabs, the round bar over a tournament's bracket
// views on a phone (RoundPager), and /account and /admin, which centre it with
// mx-auto. The route skeletons draw the same bar while those pages load.
//
// On a phone the bar is one row that scrolls sideways rather than wrapping
// to four rows above the content. Its chips don't shrink, which is why
// TAB_CHIP_CLASS holds its label to one line.
export const TAB_BAR_CLASS = `${SUNKEN_TRAY_CLASS} gap-1 max-sm:max-w-full max-sm:flex-nowrap max-sm:overflow-x-auto`;

// One chip on a TAB_BAR_CLASS bar, without a state: the shape TAB_TRIGGER_CLASS
// adds its states to, and the one the profile skeleton lights by hand.
// TabBarSkeleton ($lib/ui/TabBarSkeleton.svelte) draws its blank chips at this
// class's height. Update it when the padding or type size changes.
export const TAB_CHIP_CLASS =
	"shrink-0 whitespace-nowrap rounded px-3 py-1.5 text-sm font-bold text-tan";

// A Tabs.Trigger on a TAB_BAR_CLASS bar. Off sits at `surface`, on fills to
// the step above it.
export const TAB_TRIGGER_CLASS = `cursor-pointer ${TAB_CHIP_CLASS} transition-colors hover:bg-tan-hover data-[state=active]:bg-surface-raised data-[state=inactive]:bg-surface`;

// The padding and type size of a TOGGLE_ITEM_CLASS item, on its own so
// Select's `toggleSize` trigger reads it too and a dropdown in the same
// toolbar stands at the items' height.
export const TOGGLE_ITEM_SIZE_CLASS = "px-2.5 py-1 text-xs";

// One item of a thumbless segmented group: off sits at the panel's surface, on
// fills to the step above it. `SegmentedChips` ($lib/ui/SegmentedChips.svelte)
// is the component form. The two Yields mode toggles
// ($lib/game-detail/YieldsTab.svelte, $lib/stats/YieldsStatsPanel.svelte), the
// stats Records toggles ($lib/stats/RecordsPanel.svelte) and the stats Turn
// order game mode toggle ($lib/stats/TurnOrderPanel.svelte) read the tokens
// directly because their groups are markup on a Toolbar rather than a
// ToggleGroup of their own. Its padding and type are TOGGLE_ITEM_SIZE_CLASS,
// which Select's `toggleSize` reads too.
export const TOGGLE_ITEM_CLASS = `${TOGGLE_ITEM_SIZE_CLASS} text-tan transition-colors data-[state=off]:bg-surface data-[state=on]:bg-surface-raised`;

// The frame of a sticky control bar over a chart tab: the stats Yields,
// Records and Turn order toolbars, the stats nation selector
// ($lib/stats/NationSelect.svelte) and game detail's Yields toolbar. Each
// mount adds its own bottom margin, gap and wrapping, and `-ml-4` where it
// sits flush in a padded container (`toolbarFlush`). Those stay out of this
// string because a second `mb-*` or `gap-*` competes with this one on
// emission order rather than replacing it. `--pinned-bar` is the height of a
// bar the page pins above it, unset where there is none.
export const STICKY_TOOLBAR_CLASS =
	"sticky top-[calc(0.25rem+var(--pinned-bar,0px))] z-10 flex w-fit items-center rounded-lg border border-surface bg-surface-sunken p-2 shadow-lg";

// A site-wide strip under the header: SteamAwardsStrip and the signed-out
// banner ($lib/auth/SignedOutBanner.svelte). The caller adds its own gap and
// wrapping. SITE_STRIP_CLOSE_BTN sits absolutely at the right edge, so the
// strip's content centres on the full width, and the equal px-10 keeps the
// content clear of it.
export const SITE_STRIP_CLASS =
	"relative flex shrink-0 items-center justify-center border-b border-black bg-surface-raised px-10 py-1.5 text-sm";

export const SITE_STRIP_CLOSE_BTN =
	"absolute right-4 top-1/2 -translate-y-1/2 px-1 text-lg leading-none text-tan opacity-60 hover:opacity-100";

// Padding that keeps a box filling the viewport clear of a phone's notch and
// home indicator (#454): the root layout's chrome and game detail's
// full-screen phone tab.
export const SAFE_AREA_PADDING_CLASS =
	"pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] pt-[env(safe-area-inset-top)]";

// The raised frame a tournament bracket's match cards sit on. A card
// (BracketMatchCard) fills with the bracket panel's own surface, so it only
// shows against this frame. Used by every bracket view, such as the Swiss
// record buckets (SwissFlowBracket). The placeholder frame has a dashed border.
// It marks a championship match the backend hasn't created yet.
const BRACKET_FRAME_BASE =
	"rounded-md border bg-surface-raised px-2 py-[0.4rem]";

export const BRACKET_FRAME_CLASS = `${BRACKET_FRAME_BASE} border-tan-light/[0.08]`;

export const BRACKET_PLACEHOLDER_FRAME_CLASS = `${BRACKET_FRAME_BASE} border-dashed border-tan-light/[0.12]`;

// A small uppercase pill, such as MatchTable's Live and Completed badges and
// the game header's tournament badge. `git grep -n 'PILL_CLASS'` finds the
// others. The caller adds the fill and the text colour.
export const PILL_CLASS =
	"rounded px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide";

// The title at the head of a page about one thing, such as a game, a profile
// or a tournament. The route skeletons draw the header rows at the height
// text-lg gives them. Update them when the size changes.
export const PAGE_TITLE_CLASS = "text-lg font-bold text-gray-200";

// ─── The framed table ────────────────────────────────────────────────
//
// The framed-box table treatment the tournament match table introduced and
// the profile's Games table now shares: a raised header bar
// (surface-raised-hover, deliberately *lighter* than both zebra tones so it
// reads as chrome and never blends into a stripe — the page itself is the
// ramp's darkest tone), a contiguous zebra body with no per-cell rounding,
// and transparent cells so the row's stripe shows through.
//
// Distinct from the card-row family below, which is the border-separate look
// with a rounded box per row. A table picks one family or the other; these
// four move together.
//
// Each mount layers its own modifiers on top (a sticky header offset, the
// pointer affordance on a sortable column) — those depend on the pane the
// table scrolls in, so they stay at the call site.
export const FRAMED_TABLE_WRAPPER =
	"overflow-x-auto rounded-lg border border-black";

export const FRAMED_TABLE_TH =
	"select-none whitespace-nowrap border-b border-black bg-surface-raised-hover px-3 py-2 text-left text-[10px] font-bold uppercase tracking-wide text-gray-100 shadow-lg";

// align-top so a multi-line cell doesn't vertically center the shorter cells
// beside it.
export const FRAMED_TABLE_TD =
	"whitespace-nowrap px-3 py-2 text-left align-top text-tan";

// The <tr> carries the stripe + hover background (the cells stay transparent).
export const FRAMED_TABLE_ROW =
	"transition-colors odd:bg-surface even:bg-surface-raised hover:bg-surface-hover";

// ─── The card-row table ──────────────────────────────────────────────
//
// The other family, which the game-detail data tabs and the ad-hoc query's
// results table use: a frame holding one rounded card row per record, under a
// sunken header bar. Round the first and last cell of each row inline with
// `rounded-l-lg border-l` / `rounded-r-lg border-r`.
//
// The frame is a flex row because the data tabs stand a filter column beside
// the table; the table goes in a `min-w-0 flex-1 overflow-x-auto` child, and
// a mount with no filter column keeps that child so the two read the same.
// On a phone TABLE_FRAME_CLASS is a column, with the filters above the
// table, because the filter column beside it left the table about 110px.
// The inset frame holds no filter column and stays a row.
//
// Here rather than in $lib/game-detail/helpers because a surface outside the
// game-detail tabs needs these four strings and not that module's baked
// tables.
const TABLE_FRAME_BASE = "flex gap-4 rounded-lg p-3";
export const TABLE_FRAME_CLASS = `${TABLE_FRAME_BASE} bg-blue-gray max-sm:flex-col`;
// The same frame on the inset step, for a table that sits inside a Panel
// rather than on the page: Explore's results, where the frame is a sibling of
// the builder's PanelInset boxes across the gap and reads as one of them. Two
// `bg-` utilities in one class attribute resolve by Tailwind's emission order
// and not by the order they are written, so the surface is picked here rather
// than layered on by the caller.
export const TABLE_FRAME_INSET_CLASS = `${TABLE_FRAME_BASE} bg-surface-deep`;
export const TABLE_CLASS = "w-full border-separate border-spacing-y-1.5";
export const TABLE_HEADER_TH_CLASS =
	"sticky -top-4 z-10 cursor-pointer select-none whitespace-nowrap border-y border-surface bg-surface-sunken px-3 py-2 text-left text-[10px] font-bold uppercase tracking-wide text-gray-100 shadow-lg transition-colors hover:text-orange";
export const TABLE_CELL_TD_CLASS =
	"bg-surface p-3 text-left text-tan transition-colors duration-200 group-hover:bg-surface-hover";

// ─── Chart grid ──────────────────────────────────────────────────────
//
// A panel's charts, one per row until two fit at 48rem each. Two of those
// need 97.5rem, more than the 96rem wide track (PageLayout) ever gives, so on
// that track this is the plain stack of charts it replaced. On the 120rem full
// track of a wide display it is two across, and auto-fit spreads a lone chart
// over the row.
export const CHART_GRID_CLASS =
	"grid grid-cols-[repeat(auto-fit,minmax(min(100%,48rem),1fr))] gap-x-6";

// ─── Row card grid ───────────────────────────────────────────────────
//
// A list page's row cards (/challenges, /tournaments): one a row, then two a
// row on a wide display, each still wider than the stat row inside it needs.
// The one column is `grid-cols-1` (minmax(0, 1fr)) rather than the implicit
// auto track, which grows to a card's longest unbroken title and pushed the
// cards past a phone's edge.
export const ROW_CARD_GRID_CLASS =
	"grid grid-cols-1 gap-3 @wide/page:grid-cols-2";
