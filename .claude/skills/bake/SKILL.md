---
name: bake
description: >-
  Regenerate Per-Ankh's baked assets — terrain/hex/resource/improvement
  atlases, sprites, and the XML-derived data tables — via the `npm run bake:*`
  pipeline. Use when the user asks to bake or re-bake assets, after refreshing
  pinacotheca renders or `Reference/XML/`, or when a `zType`/sprite isn't
  rendering on a game's map view. NOT for routine coding.
metadata:
  type: project
  geometry-source: scripts/lib/atlas-bake.ts
---
# Asset Bake Pipeline

The sprite map's terrain, hex, resource, and improvement atlases are baked from a local [pinacotheca](https://github.com/becked/pinacotheca) checkout. Both source PNGs (`assets/atlas-sources/`) and outputs (`static/atlases/`, `static/sprites/`) are gitignored — bake locally on demand.

Shared cell geometry / hex masking lives in `scripts/lib/atlas-bake.ts` (`CELL_W=211`, `CELL_H=167`, `HEX_H_SPACING=199`, `HEX_V_SPACING=122`). `src/lib/utils/hex.ts` mirrors only the **HEX spacing** constants (`HEX_H_SPACING`/`HEX_V_SPACING`) for the code that draws a map, such as the map view — keep those two in sync between both sites. Cell dimensions are not mirrored: SpriteMap reads them at runtime from the atlas manifest (`cellWidth`/`cellHeight`, with literal `?? 211` / `?? 167` fallbacks), and `bake:map-picture-art` writes the cell it baked into its module.

## Commands

Assets, from a pinacotheca checkout:

```bash
npm run bake:terrain-3d        # Terrain atlas (terrain-3d.{webp,json})
npm run bake:improvements      # Improvements (base + per-family urban atlases) + nation-asset-aliases.json
npm run bake:map-picture-art   # cloud/src/generated/map-picture-art.ts — the terrain-3d cells, as
                               # base64 PNGs at each hex width the Worker's map picture draws at.
                               # Reads the baked terrain-3d atlas through .bake/atlas-manifest.json,
                               # so it runs after bake:terrain-3d, in bake:all as well
npm run bake:resources         # Resource icons
npm run bake:sprites           # Misc sprites (crests, techs, units, laws, religions, yields, projects, resources, effect-units, icons)
```

Data tables from `Reference/XML/`. These leave a `.bake/*.json` sidecar that `bake:finalize` turns into the committed TS module — running one of them alone changes nothing until finalize runs:

```bash
npm run bake:tech-names        # TECH_NAMES override table (in-game display names)
npm run bake:improvement-names # IMPROVEMENT_NAMES override table
npm run bake:goal-names        # GOAL_NAMES override table
npm run bake:name-text         # NAME_TEXT override table (character names)
npm run bake:nation-names      # NATION_NAMES override table (Hatti, Tamilakam)
npm run bake:project-icons     # PROJECT_ICON table (project zType → its 2D icon name)
npm run bake:project-names     # PROJECT_NAMES override table
npm run bake:victory-ordering  # Global victory ordering table
npm run bake:map-options       # Map option/script definition tables
npm run bake:law-classes       # Law class table (emitted to src/ AND cloud/src/)
npm run bake:specialists       # Specialist/class/eligible-improvement tables
```

Self-contained bakers — each writes its `src/lib/generated/` module directly, with no sidecar, so `bake:finalize` leaves them alone when they haven't been run:

```bash
npm run bake:science-yields    # science-yields.ts (from Reference/XML)
npm run bake:unit-stats        # unit-stats.ts (src/ AND cloud/src/; unit name/strength/tech/
                               # naval/cycle + bonus-card grants — the challenge scorer
                               # and the stats read the Worker copy, and `unitName` reads the name)
npm run bake:atlas-pool        # atlas-pool.ts (src/ AND cloud/src/; needs an owtournamentatlas checkout)
npm run bake:family-pools      # cloud/src/generated/family-pools.ts — each nation's
                               # family pool, the baseline every cut rate is measured against
npm run bake:owtt              # owtt.ts (needs a local owtt checkout, OWTT_DIR)
npm run bake:momentum          # momentum.ts (src/ AND cloud/src/; fits on a local blob corpus); --mirror-only regenerates the Worker's momentum*.ts mirrors
npm run bake:family-opinion    # family-opinion.ts (opinion bands + their city-upkeep effect)
npm run bake:character-opinion # character-opinion.ts (the coefficients a character's opinion
                               # of their own leader is summed from, and the bands that sum
                               # falls in — one of which modifies the strength of any unit
                               # that character leads)
npm run bake:effect-units      # effect-units.ts (the effect units a unit can carry — its
                               # type's, its promotions' and its general's traits' — each
                               # one's game name, its <zIconName> glyph, the six columns the
                               # game's own attack and defense are summed from, and the
                               # display gate resolved per unit type — and the promotion
                               # each promotion needs first)
npm run bake:improvement-builds # improvement-builds.ts (src/ AND cloud/src/; worker-turn build
                               # cost per improvement, plus the in-place upgrade chains the
                               # challenge scorer reads)
npm run bake:starting-techs    # starting-techs.ts (each nation's starting techs)
npm run bake:tech-tree         # tech-tree.ts (the techs ON the tech tree, in column-then-row
                               # order — the explore surface's tech picker. tech.xml holds the
                               # bonus/upgrade cards under the same TECH_ prefix, and they are
                               # separated the way the game does it, `isTechShown`
                               # (Game.cs:8274) = !bDisable && !bHide, NOT by <iColumn>, which
                               # defaults to 0 and so cannot tell a card from a column-0 tech)
npm run bake:family-classes    # family-classes.ts (the ten family classes, in familyClass.xml
                               # order — the explore surface's family-class pickers. A roster
                               # only: the names match formatEnum)
npm run bake:family-colors     # family-colors.ts (each family's in-game colour)
npm run bake:civilization-colors # civilization-colors.ts (each nation's and tribe's in-game
                               # colour, plus the base nation roster the /stats facet offers,
                               # plus the one border colour every tribe shares — the border
                               # the game paints a city no player holds)
npm run bake:game-setup        # game-setup.ts (the display name of every setup value that
                               # diverges from formatEnum, plus the victory types worth
                               # points) + game-setup-sections.ts (Old World's seven setup
                               # sections and their parameter labels, the game options with
                               # their help text and category, the difficulty-mode presets
                               # the Difficulty row is reverse-looked-up against, and the
                               # victory toggles) — two modules so the Settings tab's row
                               # model stays out of the home page's eager chunk. Replaced
                               # bake:difficulty-names and bake:game-option-names, whose
                               # DIFFICULTY_NAMES and GAME_OPTION_NAMES it subsumes.
                               # THIRD module: setup-value-order.ts (every setup value list's
                               # roster, keyed by formatEnum prefix, in the game's own order
                               # — SETUP_VALUE_NAMES' sibling, read by the explore surface's
                               # AI Aggression picker, and split out for the same eager-chunk
                               # reason the first two are. A reader that indexes it by a
                               # constant key gets only that roster in its chunk; one that
                               # iterates it gets all 185 values, which is what the split is
                               # for)
npm run bake:crest-sprites     # crest-sprites.ts (tribe → its crest, and crest → the sprite
                               # its art ships under; CREST_TRIBE_ANARCHY draws
                               # CREST_TRIBE_REBELS. Self-contained rather than
                               # sidecar+finalize, like bake:trait-names, so a checkout that
                               # hasn't run it keeps the committed table)
npm run bake:yield-colors      # yield-colors.ts (each yield's chart colour)
npm run bake:orders-sources    # orders-sources.ts (orders-per-turn + legitimacy constants)
npm run bake:ping-types        # ping-types.ts (the seven map-pin kinds IN PING.XML ORDER —
                               # the save writes a pin's kind as that index, not as a zType
                               # — with each kind's empty-text line, the Road/Urban
                               # improvement-ping sentinel labels and the "Planning {0}"
                               # string. Self-contained rather than sidecar+finalize, like
                               # bake:power-tiers; the bake FAILS if indices 5 and 6 stop
                               # being PING_NOTE / PING_IMPROVEMENT, because a reordered
                               # file would silently remap every stored pin)
npm run bake:achievements      # achievements.ts (each achievement's English name, help text
                               # and <IconName>, in achievement.xml order then the scenario
                               # overlays — the profile's Achievements tab) +
                               # achievement-log-titles.ts (every language's "Achievement
                               # Unlocked: {title}" prefix and title → id, which the parser
                               # needs because the log line carries no id). Two modules so
                               # the ten-language table rides only in the parser's worker
                               # chunk. Reads mod text files too: the scenario titles ship
                               # in Mods/*/Infos/preload-text-add.xml. Also writes
                               # cloud/src/generated/achievement-count.ts, the count the
                               # Worker's blob schema bounds player_achievements by.
                               # FAILS on an unknown {token} in achievement text ({gt} is
                               # the only one decoded)
npm run bake:mercenary-events  # mercenary-events.ts (each event story with an option that
                               # grants the chooser units through a <bMercenaryUnit> bonus:
                               # its English title and accept options, each with the unit
                               # or BONUSUNITCLASS_* and the count, plus each granted
                               # class's <aiBonusUnit> units from bonusUnitClass.xml).
                               # The parser turns a save's event history into mercenary
                               # offers with it, resolving a class to a unit; the
                               # Explore mercenary_event vocabulary and the Military rail
                               # read the titles. Reads both option forms, aeOptions and
                               # inline <EventOptions>. Also writes
                               # cloud/src/generated/mercenary-option-count.ts, the count the
                               # Worker's blob schema bounds mercenary_events by. FAILS on an
                               # accept option with more than one grant, on a title,
                               # {TEXT_*} reference or link target with no English text,
                               # and on a granted class with no units
npm run bake:power-tiers       # power-tiers.ts (military-power comparison tiers)
npm run bake:cognomens         # cognomens.ts (cognomen → legitimacy + display string)
npm run bake:trait-names       # trait-names.ts (TRAIT_NAMES override table — 105 of the 306
                               # traits, self-contained rather than sidecar+finalize, so a
                               # checkout that hasn't run it keeps the committed table
                               # instead of getting an empty one; it resolves a link()
                               # against another info table, since
                               # TRAIT_ENVOY_TO_THE_HUNS names a tribe)
npm run bake:city-names        # city-names.ts (CITY_NAMES override table — 61 of the 611
                               # city names, read through cityName(); self-contained like
                               # bake:trait-names. The game's name is what its event log
                               # writes, so the momentum summary's city names match it and
                               # not formatEnum: CITYNAME_ATHENS is "Athenai")
npm run bake:religion-names    # religion-names.ts (RELIGION_NAMES override table — the 10
                               # RELIGION_PAGAN_* religions of the 17, read through
                               # religionName(); self-contained like bake:trait-names:
                               # RELIGION_PAGAN_GREECE is "Greek Paganism")
npm run bake:wonders           # wonders.ts (src/ AND cloud/src/)
npm run bake:wonder-log-texts  # cloud/src/generated/wonder-log-texts.ts (the text of a
                               # wonder's three log rows, started / scrapped / completed,
                               # in every language. The save keeps a WONDER_ACTIVITY row's
                               # text and not which of the three it is, so the momentum
                               # summary reads the kind off the text. Worker only. FAILS on
                               # a brace token that is not an argument, on markup in the
                               # text, and on two kinds that read the same in one language)
npm run bake:victory-points    # victory-points.ts (every term of `Player.countVP` —
                               # culture tier, and the improvements/techs/projects
                               # that carry a VP-bearing <EffectPlayer>). Frontend
                               # only, unlike the dual-emits around it: the Worker
                               # reads the table through the shared helper
                               # src/lib/game-detail/victory-points.ts, which it
                               # imports across the package boundary the way
                               # games.ts imports gdp-basket.ts
npm run bake:dynasty-traits    # dynasty-traits.ts (src/ AND cloud/src/; the traits the game
                               # ties to a historical ruler) + leader-traits.ts (frontend only)
npm run bake:theology-tiers    # theology-tiers.ts (src/ AND cloud/src/; each theology's tier)
npm run bake:card-fonts        # cloud/src/generated/card-fonts.ts — the two static Inter
                               # instances the link-preview cards' rasterizer needs, from
                               # static/fonts/InterVariable-latin-opsz.woff2, plus the article
                               # card's wordmark: the 𓉑 outline from
                               # NotoSansEgyptianHieroglyphs-Regular.woff2 and the advances
                               # of "𓉑 Per Ankh", and each codepoint's advance, which the
                               # article card breaks lines with. Its sources are neither
                               # Reference/XML nor pinacotheca, so it runs on any
                               # checkout; see "Re-bake when" for its trigger
```

Not a table baker at all — `bake:challenge-mirror` regenerates the Worker's copy of the challenge scorer from the frontend source, the way `bake:momentum -- --mirror-only` does for momentum. It reads no XML, and it is in `bake:all`, so a full bake leaves no mirror stale; `cloud/src/challenges/mirror.test.ts` fails when an on-disk mirror isn't what the transform produces:

```bash
npm run bake:challenge-mirror  # cloud/src/challenges/{scoring,types}.ts from src/lib/challenges/
```

Then:

```bash
npm run bake:finalize          # Emits committed manifest TS modules + reconciles orphans
npm run bake:all               # Every baker above except the ones named below, then finalize
```

`bake:all` runs the bakers above, then `finalize`. The fences above group them by route, not by run order — which lives only in the `bake:all` chain in `package.json`, where a new baker goes at the position it needs to run. It deliberately omits `bake:owtt`, `bake:momentum` and `bake:card-fonts` — rerun those by hand when their sources change. Membership doesn't follow from what a baker reads: `bake:atlas-pool` needs an owtournamentatlas checkout and is in `bake:all`, while `bake:owtt` needs one of its own and isn't — so a new baker records its choice here either way. Separately, `bake:favicon` / `bake:og` generate site icons and OG images, and the UX-review bundle under `docs/ux-review/` is captured by `./per-ankh ux-review` (a CLI command, not an npm script).

## Adding a name-override table

The `*-names` bakers are the same script with the nouns swapped, and `bake-name-text.ts` is the copy to crib from. The shape: read the info XML's `<zType>` + name key, resolve that key with `loadEnglishText()` (`scripts/lib/reference-xml.ts`, which merges every `text-*.xml` as the game does, change files last; `loadTextEntries()` keeps every language), run it through `stripMarkup` (which already resolves OW's `link(...)` markup and plural forms), and **emit only entries whose resolved name differs from `formatEnum`** so the table holds real overrides and everything else falls through at runtime.

Two ways to land the output, and the choice is the one decision worth making. The sidecar route means four edits to `scripts/build-manifests.ts` (sidecar path const, `read*Sidecar`, `emit*Ts`, and the read/format/write/log quartet in `main`) plus a `package.json` entry in both `bake:*` and `bake:all`. The self-contained route, such as `bake-trait-names.ts`, cribs its emit from `bake-character-opinion.ts` and writes `src/lib/generated/` directly and needs no `build-manifests.ts` edit at all, which also means `bake:finalize` can't empty the table in a checkout where that baker hasn't run. Prefer it for a new table; the sidecar ones predate it. `git grep -l '\.bake/' -- 'scripts/bake-*-names.ts'` lists the name bakers that still take the sidecar route. It is also the only route a checkout without a pinacotheca tree can land at all, since `bake:finalize` throws on an empty atlas or sprite sidecar. One baker can emit more than one module, and should when its consumers sit in different chunks: rollup places a whole module in a chunk, so `bake-game-setup.ts` splits the setup vocabulary the home page's save cards reach from the Settings tab's row model, which only the lazy tab chunk reads.

Two wrinkles the newer bakers handle. OW packs a string's grammatical variants into one `~`-separated field — `TEXT_NATION_HITTITE` is `Hatti~Hittite~a Hittite~Hittites` (noun ~ adjective ~ member ~ plural) — so take field 0 for the display form. And some infos reach their text through a second hop: `nation.xml` names a `<GenderedName>` that `genderedText*.xml` maps per grammatical gender to the `TEXT_*` key. Take the masculine row, the one the game reads when no gender is given: `loadMasculineTextKeys()` in `scripts/lib/reference-xml.ts` returns it for every entry.

Reach for a table whenever a `zType`'s display name might diverge from its enum — that divergence is common and not cosmetic. `GAMEOPTION_NO_BONUS_IMPROVEMENTS` is "No Ancient Ruins" in game, `GAMEOPTION_PLAY_TO_WIN` is "Ruthless AI", every `DIFFICULTY_*` was remapped wholesale, and `VICTORYPOINT_HIGH` displays as "Very High" — which makes `formatEnum` off by a tier there and silently wrong rather than merely ugly. Assuming `formatEnum` is good enough is how wrong names ship.

## Content-hashed paths

Every baked output (atlas `.webp`/`.json` pair, every sprite PNG, `nation-asset-aliases.json`) is content-hashed. The filename embeds the first 8 hex chars of `sha256(outputBytes)` (e.g. `static/atlases/terrain-3d.a1b2c3d4.webp`). Direct unhashed URLs no longer resolve — `curl http://localhost:1420/atlases/terrain-3d.webp` returns 404.

Resolve URLs at runtime via the generated manifests:

- `ATLAS_MANIFEST` and `NATION_ALIASES_URL` from `$lib/generated/atlas-manifest`
- `SPRITE_MANIFEST` from `$lib/generated/sprite-manifest`
- `TECH_NAMES` from `$lib/generated/tech-names` (tech display-name overrides from `Reference/XML/Infos/text-infos.xml`). Read it through the wrapper that already does the lookup and the `formatEnum` fallback, so non-overridden techs fall through to the generic formatter. `git grep -n 'TECH_NAMES\['` finds the wrapper.
- `SETUP_VALUE_NAMES` from `$lib/generated/game-setup`, and `GAME_OPTIONS` / `SETUP_PARAMETERS` from `$lib/generated/game-setup-sections`. Reach for them through the helpers that already do the lookup and the `formatEnum` fallback. `git grep -n 'SETUP_VALUE_NAMES\['` finds the one for setup values. The Settings tab's whole row model lives in `gameSetupSections` (`$lib/game-detail/setup-sections`).

The sidecar bakers above also emit committed data tables (not URL manifests) under `src/lib/generated/`, through `bake:finalize`. The `*_SIDECAR` constants in `scripts/build-manifests.ts` name each sidecar it reads. A table emitted to both `src/lib/generated/` and `cloud/src/generated/` comes from the one sidecar, so never hand-mirror it.

These manifest/data modules are committed to git and regenerated by `npm run bake:finalize` (which also runs reconcile and asserts every referenced atlas/sprite file exists). The intermediate JSON sidecars are gitignored under `.bake/` (one per data baker, plus `{atlas,sprite}-manifest.json`). An empty/missing `{atlas,sprite}-manifest.json` throws, but a **missing data sidecar reads as an empty map and finalize happily emits an empty table** — so run the data baker before finalize, or you'll silently blank a table that was fine a minute ago. Hand-editing the generated TS modules will fail the existence check on the next bake; add a new asset by re-running the appropriate baker.

Hashed paths get `Cache-Control: immutable, max-age=1y` via `_headers` at the repo root.

## Re-bake when

- Pinacotheca ships refreshed renders.
- `Reference/XML/` is refreshed against a current Old World install (picks up new DLC `zType`s, nation aliases, and tech display-name changes).
- `static/fonts/InterVariable-latin-opsz.woff2` or `static/fonts/NotoSansEgyptianHieroglyphs-Regular.woff2` changes — `npm run bake:card-fonts` alone, and only then. Neither trigger above touches them, which is why it sits outside `bake:all`: a full bake could never make it produce a different file. What goes stale if it is forgotten is the face the link-preview cards render in, which would then be the old Inter while the site is on the new one, and the article card's wordmark and line breaks.

A re-bake that changes what the map picture draws reaches no stored map picture by itself. Examples are a change to `cloud/src/generated/map-picture-art.ts` or to the colours in `src/lib/generated/civilization-colors.ts`. Each game's picture is stored once and keyed on the game's `updated_at` and `MAP_PICTURE_VERSION` (`src/lib/map-picture.ts`), so bump that constant in the same change.

The link-preview cards work the same way. A stored card is keyed on the game's `updated_at` or the article's `published_at`, and on `OG_CARD_VERSION` (`src/lib/og-card.ts`). When a re-bake changes what a card draws, bump that constant in the same change. Examples are a change to `cloud/src/generated/card-fonts.ts` or to the nation colours in `src/lib/generated/civilization-colors.ts`.

`zType`s present in saves but absent from `Reference/XML/` silently won't render until Reference is updated. The bake logs any `zType → zIconName` whose target is missing and falls those `zType`s back to a generic city sprite.

Visually inspect the `Map` tab in the dev server after re-baking. Bakes are deterministic: re-running with no source changes should produce byte-identical generated TS modules (`git diff src/lib/generated/` shows nothing).
