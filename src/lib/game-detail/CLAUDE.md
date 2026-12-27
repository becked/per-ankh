# Game Detail View (`src/lib/game-detail/`)

Builds a game's two views: the analyst view at `/games/[id]` (one long page, a section per tab, with the section list beside it) and the map view at `/games/[id]/map` (the chrome over `SpriteMap`). Both mount `GameHeader` and render their tabs through `GameTab`.

## Adding to the view

- **Adding a yield chart:** add one entry to `YIELD_CHART_CONFIG` in `helpers.ts`, and add the new key to `ChartFilterKey` and `PLAYER_CHART_KEYS` in the same file.
- **Adding a tab:** create `FooTab.svelte` here, add its id to `GameTabId` and an entry to `GAME_TABS` in `game-tabs.svelte.ts`, then add a loader to `LAZY_TABS` (`tab-components.svelte.ts`), a `$derived` read of it, and a branch rendering it in `GameTab.svelte`. Add its entry to `TAB_BLOCKS` in `tab-blocks.ts` too, with a block per heading or an empty object. The section list, the long page and the phone's list are built from `GAME_TABS`, in its order. The branch is guarded on the component (`tab === "foo" && FooTab`) because the chunk arrives after the section does. `LAZY_TABS` is `satisfies Record<LazyTabId, …>`, so a new id is a type error there until the loader exists. `TAB_BLOCKS` is typed the same way.
- **Adding a heading or a titled chart to a tab:** add an entry to the tab's list in `tab-blocks.ts`: its title and the rule for when a game shows it. The tab reads the title and the rule from its `blocks` prop, and puts `data-block={blocks.x.anchor}` on the element a jump should land on. The section list and Search read the same entry, so never write the title or the rule a second time. A chart behind a switch names the switch position in `view`, and the switch's position lives in `GameTabState.views`. Leave out a heading titled by a nation, religion or culture level, and a sub-heading inside a block. The rules run on page load, so `tab-blocks.ts` must not import a module that adds a tab's component or a generated table the route doesn't already load.

Every tab but Overview loads on demand, one chunk each (#178). On the long page (`GameSections.svelte`) a section mounts and fetches its chunk when it comes near the view or a jump goes to it, and stays mounted. Until then it holds a minimum height. Overview stays a static import in `GameTab.svelte`: the analyst view opens on it, and it is the only one SSR renders.

`section-scroll.svelte.ts` owns scrolling on the long page. A jump holds its target in place while the sections near it load, and stops as soon as the reader scrolls. The hash follows the section in view through `replaceState`.

## Changes that need new backend data

UI-only changes work without touching the backend. But if a new chart/tab needs data not in the existing game blob, update the cloud Worker (`cloud/src/`) — add the field to the game blob shape and to the validation schemas (see `cloud/src/CLAUDE.md`).

Deploy the Worker schema change **before** releasing the frontend that depends on it.

## Per-player vs whole-game data (a correctness trap)

Stats bugs here have come from conflating whole-game state with the current player's. Gate on the **player's own** data, not "any player": e.g. a naval/tech-unlock marker should key off the player's own units, not any player's — otherwise player A's boat lights up player B's markers in an FFA. Watch for mixing a fog-limited roster count with a complete power stat. Use `getNationChartColor(player.nation, i)` from `$lib/config` for per-player series color, never a gray literal.

## Momentum (the duel win-probability curve)

`momentum.ts` is the scorer, and it is the **source of truth**: the Worker's `cloud/src/momentum.ts` is GENERATED from it. The same holds for every module here that `MOMENTUM_MIRRORS` (`scripts/momentum-mirror.ts`) names, and each one's header says so. After editing one, run `npm run bake:momentum -- --mirror-only` (no corpus needed) to regenerate the mirrors. Never hand-edit a mirror: a regeneration test pins it byte-for-byte. The model, its fitted weights (`$lib/generated/momentum`), and its validation suite live in `scripts/bake-momentum.ts`.

Refitting the weights (`npm run bake:momentum`, needs `MOMENTUM_CORPUS_DIR`) is an **explicit act**, deliberately excluded from `bake:all` — a finished game's curve must never drift because a bake re-ran. A refit keeps `MOMENTUM_MODEL_VERSION`; a form change bumps it, and every scored D1 row records `momentum_version` so vintages stay distinguishable.
