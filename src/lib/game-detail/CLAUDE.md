# Game Detail View (`src/lib/game-detail/`)

Builds a game's two views: the analyst view at `/games/[id]` (the tab strip) and the map view at `/games/[id]/map` (the chrome over `SpriteMap`). Both mount `GameHeader` and render their tabs through `GameTab`.

## Adding to the view

- **Adding a yield chart:** add one entry to `YIELD_CHART_CONFIG` in `helpers.ts`, and add the new key to `ChartFilterKey` and `PLAYER_CHART_KEYS` in the same file. Its entry in `tab-blocks.ts` is built from the config.
- **Adding a chart or table:** if its title is the same in every game, add an entry to its tab in `tab-blocks.ts` (`overview-blocks.ts` for Overview). The entry holds the title, the rule for when a game has it, and the switch position when it sits behind a switch. The "Find in this game" dialog lists it from there. In the tab, read the title and the rule from `blocks.<id>`, and put `data-block={blocks.<id>.anchor}` on the element a jump should land on. Overview has no `blocks`: it reads `OVERVIEW.<id>.title` and `overviewAnchor("<id>")`. Leave out a block titled by a nation, a religion or a culture level, and a sub-heading inside a block. Add an alias only for a common word the title lacks.
- **Adding a switch between charts:** put its positions in `ChartViews` and its default in `GameTabState.views` (`game-tabs.svelte.ts`), so the dialog can set it.
- **Adding a kind of named thing to the search:** add it to `namedEntries` in `find-index.ts`.
- **Adding a tab:** create `FooTab.svelte` here, add its id to `GameTabId` and an entry to `GAME_TABS` in `game-tabs.svelte.ts`, then add a loader to `LAZY_TABS` (`tab-components.svelte.ts`), a `$derived` read of it, and a branch rendering it in `GameTab.svelte`. Add its entry to `TAB_BLOCKS` in `tab-blocks.ts`, empty when nothing in the tab has a fixed title. The tab strip is built from `GAME_TABS`; the branch is guarded on the component (`tab === "foo" && FooTab`) because the chunk arrives after the pane does. `LAZY_TABS` is `satisfies Record<LazyTabId, …>`, so a new id is a type error there until the loader exists.

Every tab but Overview loads on demand — one chunk each, fetched when the tab is first opened (#178). Overview is the exception and stays a static import in `GameTab.svelte`: it is the tab both views open on and the only one SSR renders. `tab-blocks.ts` and the Find dialog load on demand too, so import neither from a module the route loads first. Types are fine.

## Changes that need new backend data

UI-only changes work without touching the backend. But if a new chart/tab needs data not in the existing game blob, update the cloud Worker (`cloud/src/`) — add the field to the game blob shape and to the validation schemas (see `cloud/src/CLAUDE.md`).

Deploy the Worker schema change **before** releasing the frontend that depends on it.

## Per-player vs whole-game data (a correctness trap)

Stats bugs here have come from conflating whole-game state with the current player's. Gate on the **player's own** data, not "any player": e.g. a naval/tech-unlock marker should key off the player's own units, not any player's — otherwise player A's boat lights up player B's markers in an FFA. Watch for mixing a fog-limited roster count with a complete power stat. Use `getNationChartColor(player.nation, i)` from `$lib/config` for per-player series color, never a gray literal.

## Momentum (the duel win-probability curve)

`momentum.ts` is the scorer, and it is the **source of truth**: the Worker's `cloud/src/momentum.ts` is GENERATED from it. The same holds for every module here that `MOMENTUM_MIRRORS` (`scripts/momentum-mirror.ts`) names, and each one's header says so. After editing one, run `npm run bake:momentum -- --mirror-only` (no corpus needed) to regenerate the mirrors. Never hand-edit a mirror: a regeneration test pins it byte-for-byte. The model, its fitted weights (`$lib/generated/momentum`), and its validation suite live in `scripts/bake-momentum.ts`.

Refitting the weights (`npm run bake:momentum`, needs `MOMENTUM_CORPUS_DIR`) is an **explicit act**, deliberately excluded from `bake:all` — a finished game's curve must never drift because a bake re-ran. A refit keeps `MOMENTUM_MODEL_VERSION`; a form change bumps it, and every scored D1 row records `momentum_version` so vintages stay distinguishable.
