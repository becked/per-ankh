# Old World Save File Format Reference

## Overview

Old World save files are **ZIP archives** containing a single XML file. The XML file contains the complete game state including map data, player information, cities, characters, events, and game history.

### File Structure

```
match_*.zip
└── OW-{MapName}-Year{N}-{Timestamp}.xml
```

**Example:**

- Archive: `match_426504721_anarkos-becked.zip`
- Contains: `OW-Persia-Year69-2025-09-20-09-47-27.xml` (2.6 MB uncompressed)

### Accessing Save File Content

The local corpus of real saves is `test-data/saves/`. A fresh clone starts with it empty, and `test-data/saves/README.md` says how to fill it.

```bash
# List contents
unzip -l test-data/saves/<save>.zip

# Extract to examine
unzip test-data/saves/<save>.zip

# Quick peek at XML content
unzip -p test-data/saves/<save>.zip '*.xml' | head -n 100
```

---

## XML Document Structure

### Processing Instructions

```xml
<?xml version="1.0" encoding="utf-8"?>
<?ActivePlayer 0?>
```

The `ActivePlayer` processing instruction indicates which player is currently active (0-based index).

### Root Element: `<Root>`

The root element contains all game data. Its attributes hold game settings and metadata. Which attributes appear varies from save to save.

#### Root Attributes

**Game Identity:**

- `GameId`: Unique UUID for the game session
- `GameName`: Human-readable game name (e.g., "anarkos vs becked 2.0")
- `SaveDate`: Date string when save was created (e.g., "20 September 2025")
- `Version`: Game version (e.g., "Version: 1.0.79513")

**Map Configuration:**

- `MapWidth`: Map width in tiles (e.g., 46)
- `MinLatitude`: Minimum latitude for map generation (e.g., 35)
- `MaxLatitude`: Maximum latitude for map generation (e.g., 55)
- `MapEdgesSafe`: Boolean - whether map edges are safe zones
- `MinCitySiteDistance`: Minimum distance between city sites (e.g., 8)
- `MapClass`: Map type (e.g., `MAPCLASS_CoastalRainBasin`)
- `MapAspectRatio`: Aspect ratio (e.g., `MAPASPECTRATIO_SQUARE`)
- `MapSize`: Size category (e.g., `MAPSIZE_SMALLEST`)

**Map Seeds:**

- `FirstSeed`: Initial random seed (e.g., 58702068)
- `MapSeed`: Map generation seed (same as FirstSeed in most cases)

**Game Mode Settings:**

- `GameMode`: Mode type (e.g., `NETWORK` for multiplayer)
- `TurnStyle`: Turn timer style (e.g., `TURNSTYLE_TIGHT`)
- `TurnTimer`: Turn timer duration (e.g., `TURNTIMER_SLOW`)
- `SimultaneousTurns`: Boolean (0 or 1) - simultaneous turn mode
- `OpponentLevel`: AI difficulty (e.g., `OPPONENTLEVEL_PEACEFUL`)
- `TribeLevel`: Barbarian tribe difficulty (e.g., `TRIBELEVEL_NORMAL`)

**Game Rules:**

- `Development`: Starting development level (e.g., `DEVELOPMENT_FLEDGLING`)
- `HumanDevelopment`: Human player development (e.g., `DEVELOPMENT_NONE`)
- `Advantage`: Player advantage setting (e.g., `ADVANTAGE_NONE`)
- `SuccessionGender`: Gender succession rules (e.g., `SUCCESSIONGENDER_ABSOLUTE_COGNATIC`)
- `SuccessionOrder`: Succession order rules (e.g., `SUCCESSIONORDER_PRIMOGENITURE`)
- `Mortality`: Character mortality rate (e.g., `MORTALITY_STANDARD`)
- `TurnScale`: What each turn represents (e.g., `TURNSCALE_YEAR`)
- `TeamNation`: Team/nation configuration (e.g., `TEAMNATION_GAME_UNIQUE`)
- `ForceMarch`: Force march rules (e.g., `FORCEMARCH_DOUBLE_FATIGUE`)
- `EventLevel`: Event frequency (e.g., `EVENTLEVEL_MODERATE`)
- `VictoryPointModifier`: Victory point scaling (e.g., `VICTORYPOINT_MEDIUM_HIGH`)

#### Root Children - Top-Level Sections

The root element contains multiple types of child elements, organized by function:

**Count by Element Type (example from 2-player game):**

- `Tile`: 2024 elements (map tiles)
- `Character`: 101 elements (all characters in game)
- `City`: 14 elements (all cities)
- `Tribe`: 10 elements (barbarian tribes)
- `Player`: 2 elements (player data)
- Various configuration sections: 1 element each

**Configuration Sections:**

- `GameContentEnabled`: DLC/expansion content hashes
- `Team`: Player team assignments
- `Difficulty`: Per-player difficulty settings
- `Development`: Per-player development levels
- `Nation`: Per-player nation selections
- `Dynasty`: Per-player dynasty selections
- `Archetype`: Per-player leader archetypes
- `Humans`: Which players are human-controlled
- `StartingPlayerOptions`: Per-player starting options
- `GameOptions`: Game-wide option flags
- `OccurrenceLevels`: Event occurrence settings
- `VictoryEnabled`: Enabled victory conditions
- `GameContent`: Active DLC list
- `MapMultiOptions`: Multi-selection map options
- `MapSingleOptions`: Single-selection map options

**Example GameContentEnabled:**

```xml
<GameContentEnabled
  BASE_CONTENT.1="m9NE7EwYzrw8QIMAur1i2tbi1c3pTYKE4SCQAIFDj/A="
  NATION_HITTITES.1="lagPkX2HIt83lsLqTxLZXM9+skDkUqFlkRf1UpvUnTabhepEObR9cbEG/R6mKPJw"
  AKSUM.1="7SnLuU6ZWkSWYyqtiIGSq01igMVffb9AwJJ+BJ70DAw="
  ... />
```

**Example GameOptions:**

```xml
<GameOptions>
  <GAMEOPTION_CUSTOM_LEADER />
  <GAMEOPTION_NO_UNDO />
  <GAMEOPTION_COMPETITIVE_MODE />
  <GAMEOPTION_NO_BONUS_IMPROVEMENTS />
  <GAMEOPTION_ALLOW_OBSERVE />
</GameOptions>
```

**Example VictoryEnabled:**

```xml
<VictoryEnabled>
  <VICTORY_POINTS />
  <VICTORY_TIME />
  <VICTORY_CONQUEST />
</VictoryEnabled>
```

**Example GameContent:**

```xml
<GameContent>
  <DLC_HEROES_OF_AEGEAN />
  <DLC_THE_SACRED_AND_THE_PROFANE />
  <DLC_PHARAOHS_OF_THE_NILE />
  <DLC_WONDERS_AND_DYNASTIES />
  <DLC_BEHIND_THE_THRONE />
  <DLC_CALAMITIES />
</GameContent>
```

---

## Player Element

**Location:** `/Root/Player[@ID]`
**Count:** One per player, AI players included

### Player Attributes

Players are identified by a 0-based `ID` attribute and contain comprehensive player state.

**Example Attributes:**

```xml
<Player
  ID="0"
  Name="anarkos"
  Email=""
  OnlineID="00000000000000000"
  CustomReminder=""
  Language="LANGUAGE_ENGLISH"
  Nation="NATION_PERSIA"
  Dynasty="DYNASTY_CYRUS"
  AIControlledToTurn="2147483647"
  ...>
```

**Key Attributes:**

- `ID`: Player index (0-based, **IMPORTANT:** ID=0 is valid!)
- `Name`: Player username
- `Email`: Player email (usually empty in tournament saves)
- `OnlineID`: Steam/platform ID
- `Language`: The player's language (`LANGUAGE_*`), written only for a player that has one. The player's event-log rows are written in it.
- `Nation`: Selected nation (e.g., `NATION_PERSIA`)
- `Dynasty`: Selected dynasty (e.g., `DYNASTY_CYRUS`)
- `AIControlledToTurn`: When AI control ends (2147483647 = never for human players)

### Player Children - Overview

The Player element has **~75 different child element types** containing various aspects of player state.

#### Simple Value Elements

Elements containing single values (usually integers or enums):

```xml
<OriginalCapitalCityID>0</OriginalCapitalCityID>
<FounderID>9</FounderID>
<ChosenHeirID>20</ChosenHeirID>
<LastDoTurn>69</LastDoTurn>
<TimeStockpile>1009</TimeStockpile>
<Legitimacy>100</Legitimacy>
<RecruitLegitimacy>15</RecruitLegitimacy>
<AmbitionDelay>10</AmbitionDelay>
<BuyTileCount>0</BuyTileCount>
<StateReligionChangeCount>1</StateReligionChangeCount>
<TribeMercenaryCount>0</TribeMercenaryCount>
<StartTurnCities>7</StartTurnCities>
<TechResearching>TECH_STONECUTTING</TechResearching>
<PopupTechDiscovered>TECH_MANOR</PopupTechDiscovered>
<SuccessionGender>SUCCESSIONGENDER_ABSOLUTE_COGNATIC</SuccessionGender>
<TheologyEstablishedCount>0</TheologyEstablishedCount>
```

#### Boolean/Flag Elements

Elements that are present (true) or absent (false):

```xml
<Founded />
<Surrendered />
<TurnEnded />
<CompletedGameSaved />
```

#### Resource/Yield Elements

**YieldStockpile** - Current resource stockpiles:

```xml
<YieldStockpile>
  <YIELD_CIVICS>253</YIELD_CIVICS>
  <YIELD_TRAINING>1360</YIELD_TRAINING>
  <YIELD_SCIENCE>169</YIELD_SCIENCE>
  <YIELD_ORDERS>219</YIELD_ORDERS>
  <YIELD_IRON>138</YIELD_IRON>
  <YIELD_STONE>178</YIELD_STONE>
  <YIELD_WOOD>780</YIELD_WOOD>
</YieldStockpile>
```

#### Technology Elements

**TechProgress** - Research progress on technologies (cost in science points):

```xml
<TechProgress>
  <TECH_STONECUTTING>856</TECH_STONECUTTING>
  <TECH_STONECUTTING_BONUS_STONE>620</TECH_STONECUTTING_BONUS_STONE>
  <TECH_DIVINATION>820</TECH_DIVINATION>
  <TECH_ADMINISTRATION>968</TECH_ADMINISTRATION>
  ...
</TechProgress>
```

**TechCount** - Number of times each tech has been discovered:

```xml
<TechCount>
  <TECH_IRONWORKING>1</TECH_IRONWORKING>
  <TECH_TRAPPING>1</TECH_TRAPPING>
  <TECH_SPEARMEN>1</TECH_SPEARMEN>
  ...
</TechCount>
```

**Other Tech Elements:**

- `TechAvailable`: Available techs to research
- `TechLocked`: Locked technologies
- `TechPassed`: Technologies passed on
- `TechTrashed`: Trashed technologies
- `TechTarget`: Current tech research target

#### Laws and Government

**ActiveLaw** - The law in force in each law class. Each child is named for the class (`LAWCLASS_*`) and holds the law (`LAW_*`):

```xml
<ActiveLaw>
  <LAWCLASS_ORDER>LAW_PRIMOGENITURE</LAWCLASS_ORDER>
  <LAWCLASS_SLAVERY_FREEDOM>LAW_SLAVERY</LAWCLASS_SLAVERY_FREEDOM>
  <LAWCLASS_COLONIES_SERFDOM>LAW_SERFDOM</LAWCLASS_COLONIES_SERFDOM>
</ActiveLaw>
```

**LawClassChangeCount** - Times each law category was changed:

```xml
<LawClassChangeCount>
  <LAWCLASS_ORDERS>1</LAWCLASS_ORDERS>
  <LAWCLASS_TRAINING>1</LAWCLASS_TRAINING>
  <LAWCLASS_DISCIPLINE>1</LAWCLASS_DISCIPLINE>
  <LAWCLASS_SUCCESSION>1</LAWCLASS_SUCCESSION>
</LawClassChangeCount>
```

#### Goals and Missions

**GoalList** - The player's goals, one `<GoalData>` each. Every `<GoalData>` in `test-data/saves/` carries `Type`, `ID`, `LeaderID`, `Turn`, `TribesKilled`, `YieldsProduced` and `Stats`. `MissionsCompleted` and `YieldsSold` are on every `<GoalData>` from build 1.0.75065 on, and on none from 1.0.74722 or earlier. The other children vary by goal:

```xml
<GoalList>
  <GoalData>
    <Type>GOAL_THREE_CONNECTED_CITIES</Type>
    <ID>0</ID>
    <LeaderID>3</LeaderID>
    <Turn>36</Turn>
    <MaxTurns>20</MaxTurns>
    <Finished />
    ...
  </GoalData>
  ...
</GoalList>
```

**GoalStartedCount** - Count of started goals by type:

```xml
<GoalStartedCount>
  <GOAL_IRON_THRONE>1</GOAL_IRON_THRONE>
  <GOAL_THE_IRON_THRONE>1</GOAL_THE_IRON_THRONE>
  <GOAL_KINGDOM>1</GOAL_KINGDOM>
  <GOAL_CITIES>1</GOAL_CITIES>
</GoalStartedCount>
```

**MissionStartedTurn** - Turn each mission type was started:

```xml
<MissionStartedTurn>
  <MISSION_PRODUCTION>36</MISSION_PRODUCTION>
  <MISSION_IMPROVEMENTS>62</MISSION_IMPROVEMENTS>
  <MISSION_FOOD>32</MISSION_FOOD>
  <MISSION_WONDERS>32</MISSION_WONDERS>
</MissionStartedTurn>
```

#### Bonuses and Modifiers

**BonusCount** - Count of bonuses applied (126+ different bonus types):

```xml
<BonusCount>
  <BONUS_XP_CHARACTER_SMALL>8</BONUS_XP_CHARACTER_SMALL>
  <BONUS_XP_CHARACTER_AVERAGE>5</BONUS_XP_CHARACTER_AVERAGE>
  <BONUS_XP_CHARACTER_LARGE>1</BONUS_XP_CHARACTER_LARGE>
  <BONUS_GIVE_TRAIT_BLINDED>1</BONUS_GIVE_TRAIT_BLINDED>
  <BONUS_KILL_CHARACTER>2</BONUS_KILL_CHARACTER>
  <BONUS_SET_TACTICIAN_ARCHETYPE>1</BONUS_SET_TACTICIAN_ARCHETYPE>
  ...
</BonusCount>
```

#### Resources and Luxuries

**ResourceRevealed** - Which resources have been discovered:

```xml
<ResourceRevealed>
  <RESOURCE_FOOD>1</RESOURCE_FOOD>
  <RESOURCE_WOOD>1</RESOURCE_WOOD>
  <RESOURCE_STONE>1</RESOURCE_STONE>
  <RESOURCE_IRON>1</RESOURCE_IRON>
  <RESOURCE_DEER>1</RESOURCE_DEER>
  ...
</ResourceRevealed>
```

#### Families

**Families** - The nation's families, one self-closing child named for each family:

```xml
<Families>
  <FAMILY_ACHAEMENID />
  <FAMILY_ARSACID />
  <FAMILY_SASANID />
</Families>
```

**FamilyHeadID** - Character ID of each family head:

```xml
<FamilyHeadID>
  <FAMILY_ACHAEMENID>9</FAMILY_ACHAEMENID>
  <FAMILY_ARSACID>72</FAMILY_ARSACID>
  <FAMILY_SASANID>64</FAMILY_SASANID>
</FamilyHeadID>
```

**FamilySeatCityID** - City ID of family seats:

```xml
<FamilySeatCityID>
  <FAMILY_ACHAEMENID>0</FAMILY_ACHAEMENID>
  <FAMILY_ARSACID>10</FAMILY_ARSACID>
  <FAMILY_SASANID>7</FAMILY_SASANID>
</FamilySeatCityID>
```

#### Leaders and Council

**Leaders** - List of leader character IDs:

```xml
<Leaders>
  <ID>9</ID>
  <ID>20</ID>
  <ID>64</ID>
</Leaders>
```

**CouncilCharacter** - Characters in council positions:

```xml
<CouncilCharacter>
  <COUNCIL_SPYMASTER>64</COUNCIL_SPYMASTER>
  <COUNCIL_CHANCELLOR>72</COUNCIL_CHANCELLOR>
</CouncilCharacter>
```

#### History Tracking

Several elements track turn-by-turn history (typically one entry per turn):

**LegitimacyHistory** - Legitimacy score per turn:

```xml
<LegitimacyHistory>
  <T2>100</T2>
  <T3>100</T3>
  <T4>100</T4>
  ...
  <T69>100</T69>
</LegitimacyHistory>
```

**MilitaryPowerHistory** - Military power rating per turn:

```xml
<MilitaryPowerHistory>
  <T2>0</T2>
  <T3>0</T3>
  <T4>18</T4>
  ...
  <T69>142</T69>
</MilitaryPowerHistory>
```

**PointsHistory** - Victory points, sampled at the **top of each seat's own turn**:

```xml
<PointsHistory>
  <T2>0</T2>
  <T3>0</T3>
  <T4>2</T4>
  ...
  <T69>157</T69>
</PointsHistory>
```

Not the save's victory-point total. `Player.updateHistoryRates` (Player.cs:17065) stores `countVP()` against the current turn, and `Player.doTurn` (Player.cs:17017) calls it as its **first** statement, before `processTurn` — so the value keyed to turn T is that seat's total the instant its turn T began, before that turn's culture growth, wonder completions, captures and losses. `Player.setTurnPoints` (Player.cs:11378) then writes only on a change, so the series is sparse and a seat's last entry can predate the save by many turns; a dead seat's freezes at elimination. The game's own stats graph reads this series and agrees with it, but its victory screen does not: `CompletedGame.Init` (CompletedGame.cs:95) takes `player.countVP()` live. For the end-state total, recompute — `src/lib/game-detail/victory-points.ts` is that recomputation, and across `test-data/saves/` it differs from the last recorded entry on 96 of the 312 seats that hold one in a game it answers for.

**YieldRateHistory** - Production rates per turn by yield type:

```xml
<YieldRateHistory>
  <YIELD_FOOD>
    <T2>11</T2>
    <T3>11</T3>
    ...
  </YIELD_FOOD>
  <YIELD_GROWTH>
    <T2>0</T2>
    <T3>0</T3>
    ...
  </YIELD_GROWTH>
  ...
</YieldRateHistory>
```

**YieldTotalHistory** - Each yield's cumulative total per turn, in the same shape as `YieldRateHistory`. Discontent and Maintenance have no total. `Player.updateHistoryTotals` (`Player.cs`) records `getYieldTotal` against the current turn. It skips a yield whose `SubtractFromYield` is set, and `yield.xml` sets it for `YIELD_DISCONTENT` and `YIELD_MAINTENANCE`. In `test-data/saves/`, no save from build 1.0.81098 or earlier has this element, and every save from 1.0.81366 on does.

**FamilyOpinionHistory** - Family opinion ratings per turn:

```xml
<FamilyOpinionHistory>
  <FAMILY_ACHAEMENID>
    <T2>100</T2>
    <T3>100</T3>
    ...
  </FAMILY_ACHAEMENID>
  ...
</FamilyOpinionHistory>
```

**ReligionOpinionHistory** - Religion opinion ratings per turn:

```xml
<ReligionOpinionHistory>
  <RELIGION_PAGAN_PERSIA>
    <T14>100</T14>
    <T15>100</T15>
    ...
  </RELIGION_PAGAN_PERSIA>
  ...
</ReligionOpinionHistory>
```

#### Events and Stories

**AllEventStoryTurn** - When each event story type was triggered:

```xml
<AllEventStoryTurn>
  <EVENTSTORY_COURTIER_MISSION_PRODUCTION>36</EVENTSTORY_COURTIER_MISSION_PRODUCTION>
  <EVENTSTORY_COURTIER_MISSION_FOOD>32</EVENTSTORY_COURTIER_MISSION_FOOD>
  ...
</AllEventStoryTurn>
```

**EventClassTurn** - When each event class occurred:

```xml
<EventClassTurn>
  <EVENTCLASS_FAMILY>69</EVENTCLASS_FAMILY>
  <EVENTCLASS_RELIGION>68</EVENTCLASS_RELIGION>
  <EVENTCLASS_CHARACTER>62</EVENTCLASS_CHARACTER>
  ...
</EventClassTurn>
```

**PlayerEventStoryTurn**, **FamilyEventStoryTurn**, **ReligionEventStoryTurn**, **TribeEventStoryTurn** - Similar structures for different event categories.

**PlayerEventStoryOption**, **TribeEventStoryOption**, **FamilyEventStoryOption**, **ReligionEventStoryOption** - The event options the player chose, one child per subject and option:

```xml
<PlayerEventStoryOption>
  <P.0.EVENTOPTION_LAW_SERFDOM />
  <P.0.EVENTOPTION_SEA_PEOPLES_0 />
  ...
</PlayerEventStoryOption>
<TribeEventStoryOption>
  <TRIBE_GAULS.EVENTOPTION_MARRIAGE_POLY_TRIBE_NO />
  ...
</TribeEventStoryOption>
```

`Player.makeDecision` (`Player.cs:13962`) adds the chosen option to the set of each player, tribe, religion or family subject of the event. A child is named `<subject>.<option>`, and a player subject is `P.<player index>`. Each set holds a (subject, option) pair once (`Player.makePlayerEventStoryOption`, `Player.cs:11680`), so a child carries no turn and no count. An option chosen in two firings of one event is one child. `Player.readGameXML` (`Player.cs:4333`) also accepts `BarbarianEventStoryOption` as the tribe set's name. None of the 100 saves in `test-data/saves` writes it. An event story that defines its options inline (`<EventOptions>` in `eventStory-eoti.xml`) names them `EVENTOPTION_<story>_<n>` (`InfoEventStory.ReadOptions`, `InfoBase.cs:2933`), and the sets record that name.

#### Production Tracking

**UnitsProduced** - Count of units produced by type:

```xml
<UnitsProduced>
  <UNIT_SETTLER>3</UNIT_SETTLER>
  <UNIT_SCOUT>1</UNIT_SCOUT>
  <UNIT_WARRIOR>6</UNIT_WARRIOR>
  <UNIT_SLINGER>4</UNIT_SLINGER>
  ...
</UnitsProduced>
```

**UnitsProducedTurn** - A per-turn copy of the `UnitsProduced` counts. `Player.processTurn` (`Player.cs`) sets each unit type's entry to `getUnitsProduced` at the end of the player's turn processing. The values are counts. For every player in `test-data/saves/`, it equals `<UnitsProduced>`.

```xml
<UnitsProducedTurn>
  <UNIT_SETTLER>3</UNIT_SETTLER>
  <UNIT_SCOUT>1</UNIT_SCOUT>
  <UNIT_WARRIOR>6</UNIT_WARRIOR>
  ...
</UnitsProducedTurn>
```

**ProjectsProduced** - Count of projects completed:

```xml
<ProjectsProduced>
  <PROJECT_TRAIN_DISCIPLE>1</PROJECT_TRAIN_DISCIPLE>
  <PROJECT_SPREAD_RELIGION>1</PROJECT_SPREAD_RELIGION>
  <PROJECT_HOLD_FESTIVAL>1</PROJECT_HOLD_FESTIVAL>
  ...
</ProjectsProduced>
```

#### AI Data

**AI** - AI decision-making data (53+ child elements):

```xml
<AI>
  <LastCityProdRecalc>69</LastCityProdRecalc>
  <LastMilitaryEval>69</LastMilitaryEval>
  <TurnsSinceFullProdRecalc>3</TurnsSinceFullProdRecalc>
  ... (extensive AI state data)
</AI>
```

**LastSeenUnits** - remembered unit sightings. An AI-state element under `<Player><AI>` or `<Tribe><AI>` — **never** a `<Tile>` child.

```xml
<Player ID="0">
  <AI>
    <LastSeenUnits>
      <Unit TileID="773">14</Unit>
      <Unit TileID="678">57</Unit>
    </LastSeenUnits>
  </AI>
</Player>
```

Each child is a reference, not a unit definition: the `TileID` attribute is where the unit was last seen, and the element text is that unit's `ID`. Nothing else is written — no `Type`, no `Player`, no turn. `PlayerAI.writeGameXML` (`PlayerAI.cs:1308`) emits the block from `mdLastSeenUnits`, which `PlayerAI.setLastSeenUnit` (`PlayerAI.cs:4083`) keys by unit id with the tile id as the value.

Because no turn is recorded, this is end-of-game remembered state rather than a position history, and it is not a second source of unit positions — the current ones live in `<Tile>/<Unit>`.

Measured 2026-10-13 across all 13 saves in `test-data/saves`: 38 `<LastSeenUnits>` blocks in 12 of the 13 (absent only from the turn-1 hotseat), 3–151 entries each; 33 under `<Player><AI>`, 5 under `<Tribe><AI>`, none under `<Tile>`. Every child is a `<Unit>` whose only attribute is `TileID`.

#### UI and Player Interaction

**PlayerOptions** - UI and gameplay preferences:

```xml
<PlayerOptions>
  <PLAYEROPTION_NO_TUTORIAL />
</PlayerOptions>
```

**TurnSummary** - Summary data for the turn:

```xml
<TurnSummary>
  <Turn>...</Turn>
</TurnSummary>
```

**PopupList** - Queued UI popups:

```xml
<PopupList>
  <Popup>...</Popup>
</PopupList>
```

**Pings** - Map pins. The game calls the system **Map Pins** (`TEXT_UI_PLACE_MAP_PIN`, `Reference/XML/Infos/text-ui.xml:4499`); the two kinds that reach a save are a **Note**, which carries text its author typed, and an **Improvement pin**, which names what they meant to build there. `Player.writeGameXML` (`Player.cs:3567-3599`) writes each as ATTRIBUTES on a self-closing element — there are no children.

```xml
<Pings>
  <Ping PingType="5" Turn="83" RemindTurn="0" Tile="329" Text="hold this ridge" />
  <Ping PingType="6" Turn="73" RemindTurn="0" Tile="406" Text="" Improvement="IMPROVEMENT_WATERMILL" />
</Pings>
```

**`PingType` is an integer, not a zType.** The writer emits `ping.meType.ToString()`, so the value is an index into `Reference/XML/Infos/ping.xml`'s entry order with the leading template `<Entry>` dropped: 0 `PING_GENERIC`, 1 `PING_ATTACK`, 2 `PING_RETREAT`, 3 `PING_USE`, 4 `PING_FOUND`, 5 `PING_NOTE`, 6 `PING_IMPROVEMENT`. `src/lib/generated/ping-types.ts` is that table, baked.

**Retention is per kind, and more than two kinds survive.** `updatePings` clears a pin once `iPingTurnDuration > 0 && turn - placedTurn >= duration` (`Player.cs:22136-22137`). `PING_NOTE` and `PING_IMPROVEMENT` declare no duration at all and never expire. `PING_FOUND` declares `<iMPTurnDuration>0</iMPTurnDuration>` and goes only when its tile gains city territory (`bFound`, `Player.cs:22135`). `PING_GENERIC`, `PING_ATTACK` and `PING_RETREAT` declare `<iMPTurnDuration>2</iMPTurnDuration>` and `PING_USE` `1`, with no `<iSPTurnDuration>` beside them — so those four expire in multiplayer and never outside it.

**There is no history.** `<Pings>` is the set alive at the save turn. `addPing` calls `removePing(tileID)` first (`Player.cs:21998-22000`), so a player holds at most one pin per tile and an overwritten or deleted pin leaves nothing behind. The log is no help either: `GameLogType.PING` is not one of the types `isPermanentGameLog` keeps (`Player.cs:15613-15643`), and `clearTurnLogData` drops the turn log each turn (`Player.cs:15702`). Each pin's `Turn` is therefore a floor on when it was on the map, not a window.

`Tile="-1"` is a pin on no tile, which `canPingTile` permits (`Player.cs:22114`). `Improvement` is an improvement zType except for the sentinels the writer spells out by name — `GENERIC`, `ROAD`, `URBAN`, which are indices past the end of the improvement array (`InfoHelpers.cs:2923-2937`) — and older builds wrote at least one more. Note text is escaped XML: named entities and numeric character references alike.

Measured 2026-10-25 across all 116 saves in `test-data/saves`: 1,403 pins in 61 of them, 140 at the most in one save. 981 `PING_IMPROVEMENT`, 419 `PING_NOTE`, 2 `PING_FOUND`, 1 `PING_GENERIC` (placed on turn 62 of a NETWORK game saved at turn 62, inside its two-turn life rather than outliving it), and none of the other three. 88 distinct improvement targets, 3 of them sentinels — 32 `ROAD`, 16 `GENERIC`, 1 `RESOURCE`, which no branch in the current `writeGameXML` produces; no `URBAN`. 25 of the 419 notes carry empty text. Note text runs to 126 characters at the longest and 3 of the 394 non-empty ones carry `&#xA;`, so notes are multi-line. `RemindTurn` is `0` on 1,400 of the 1,403 and is not read by the parser. One pin carries `Tile="-1"`.

Parsed since `PARSER_VERSION` 2.30.0 (`src/lib/parser/parsers/pings.ts`) as the blob's `pings`. A pin names a seat rather than a viewer, and the save writes every seat's — including seats that did not write the file — which is what the blob carries and what a read of it serves, to owner and non-owner alike. In game, `buildTileTooltipPingText` (`HelpText.Game.cs:5325-5332`) shows a tile's pins only to the active team; that gate is on a live game and the save does not carry it.

**ChatLogList** - In-game chat messages:

```xml
<ChatLogList>
  <Chat>...</Chat>
  <Chat>...</Chat>
  ...
</ChatLogList>
```

---

## LogData (Event Logs)

**Location:** `/Root/Player[@ID]/PermanentLogList/LogData`, `/Root/Player[@ID]/TurnLogList/LogData` and `/Root/Player[@ID]/ChatLogList/LogData`
**Purpose:** Per-player event history, as surfaced in the game UI's log panel
**Persistence:** `<PermanentLogList>` keeps the permanent event types for the whole game. `<TurnLogList>` holds every type, but only the recent entries. `<ChatLogList>` holds `CHAT` entries until the player clears the chat. Read [LogData retention](#logdata-retention) before treating the log as a historical source.

### LogData Structure

Each `LogData` element represents a single historical event:

```xml
<LogData>
  <Text>Discovered <color=#e3c08c><link="HELP_LINK,HELP_TECH,TECH_IRONWORKING">Ironworking</link></color></Text>
  <Type>TECH_DISCOVERED</Type>
  <Data1>TECH_IRONWORKING</Data1>
  <Data2>None</Data2>
  <Data3>None</Data3>
  <Turn>1</Turn>
  <TeamTurn>0</TeamTurn>
</LogData>
```

### LogData Fields

| Field      | Type       | Description                                       |
| ---------- | ---------- | ------------------------------------------------- |
| `Text`     | String     | Rich text for UI display (with color/link markup) |
| `Type`     | Enum       | Event type identifier                             |
| `Data1`    | String/Int | Primary event data (varies by Type)               |
| `Data2`    | String/Int | Secondary event data (often "None")               |
| `Data3`    | String/Int | Tertiary event data (often "None")                |
| `Data4`    | String/Int | Fourth event data field. No save in `test-data/saves/` from a build before 1.0.83788 writes it. |
| `Turn`     | Integer    | Game turn when event occurred                     |
| `TeamTurn` | Integer    | Team turn index (usually 0)                       |

### LogData Event Types

**Common Event Types:**

| Type                   | Data1           | Data2        | Data3 | Description                   |
| ---------------------- | --------------- | ------------ | ----- | ----------------------------- |
| `TECH_DISCOVERED`      | Tech ID         | None         | None  | Technology researched         |
| `LAW_ADOPTED`          | Law ID          | None         | None  | Law enacted                   |
| `CITY_FOUNDED`         | Tile ID         | None         | None  | City founded                  |
| `CITY_BREACHED`        | Tile ID         | None         | None  | City walls breached           |
| `CHARACTER_BIRTH`      | Character ID    | None         | None  | Character born                |
| `CHARACTER_DEATH`      | Character ID    | None         | None  | Character died                |
| `CHARACTER_SUCCESSION` | Character ID    | None         | None  | New ruler crowned             |
| `GOAL_STARTED`         | Goal index      | None         | None  | Ambition/Legacy started       |
| `GOAL_FINISHED`        | Goal index      | None         | None  | Ambition/Legacy completed     |
| `GOAL_FAILED`          | Goal index (-1) | None         | None  | Ambition/Legacy failed        |
| `RELIGION_FOUNDED`     | Tile ID         | Religion ID  | None  | Religion founded              |
| `TEAM_CONTACT`         | Player ID       | None         | None  | Met another player            |
| `TEAM_DIPLOMACY`       | Player ID       | None         | None  | Diplomatic action with player |
| `TRIBE_CONTACT`        | Tile ID         | Tribe index  | None  | Met barbarian tribe           |
| `COURTIER`             | Courtier type   | Character ID | None  | Courtier recruited            |

### LogData Count

Typical counts in a 69-turn game:

- Player 0: 68 LogData entries
- Player 1: 63 LogData entries

The number of events varies based on gameplay activity.

### LogData retention

`Player.pushLogData` (`Player.cs`) writes each of a player's log entries to up to four lists. It writes every entry to the turn list. It also writes the entry to the permanent list when `Player.isPermanentGameLog` returns true for its type. These two lists keep different things.

- **`<PermanentLogList>`** keeps every entry of a permanent type for the whole game. `Player.pushPermanentLogData` appends with no cap, and nothing removes entries. The permanent types include `TECH_DISCOVERED`, `LAW_ADOPTED`, `CITY_FOUNDED`, `CHARACTER_BIRTH`, `CHARACTER_DEATH`, `GOAL_STARTED`, `RELIGION_FOUNDED`, `TEAM_CONTACT` and `TRIBE_CONTACT`. `isPermanentGameLog` has the full list.
- **`<TurnLogList>`** holds entries of every type, but only recent ones. `Player.setTurnEnded` calls `Player.clearTurnLogData` when the player ends a turn, and that removes every entry logged up to the current turn. Most turn-list entries in `test-data/saves/` are from the save turn or the turn before. A player that stops ending turns stops clearing its list, so its entries can be many turns old.

The other two lists are for chat and for the AI. `<ChatLogList>` holds chat messages. `pushLogData` writes each `CHAT` entry there (`Player.pushChatLogData`). Only the player's clear-chat action (`ActionType.CLEAR_CHAT` in `Game.cs`) empties it. 43 of the 100 saves in `test-data/saves/` have one. `<AILogList>` is filled by `Player.pushDebugLogData` only in the game's internal builds, and no save in `test-data/saves/` has one.

The parser reads only `<PermanentLogList>` (`parseEventLogs`, `src/lib/parser/parsers/events.ts`).

**Permanent types are complete.** The permanent list holds every entry of its types, so the history of a permanent type can be rebuilt turn by turn.

**Other types cannot be dated.** A type that `isPermanentGameLog` does not list reaches the save only through the turn list. `IMPROVEMENT_FINISHED` is one: no save in `test-data/saves/` has it in `<PermanentLogList>`, so there is no way to date when an improvement was built. `CITY_PRODUCTION`, `EVENT_TRIGGER`, `RESOURCE_SHORTFALL`, `UNIT_KILLED` and `CHARACTER_MARRIAGE` are others. `CHAT` is the exception, because `<ChatLogList>` keeps it.

**`LAW_ADOPTED` agrees with `<ActiveLaw>`.** On every save in `test-data/saves/` that logs the type, each law held in `<ActiveLaw>` has a `LAW_ADOPTED` entry, with two exceptions. `LAWCLASS_ORDER`, the succession law, usually has none: it is a realm default rather than an adoption, and `deriveLawAdoptionHistory` skips it. Two campaign saves hold some laws with no entry. So law history is reconstructable per turn on modern saves.

**Older builds kept a different set.** No save in `test-data/saves/` from a build before 1.0.70024 has a `LAW_ADOPTED` entry. `CITY_CAPTURED`, `OFFENSIVE_LAUNCHED` and `TILE_CHANGED` are in `<PermanentLogList>` in some saves from builds up to 1.0.79004, and in none from later builds.

### Ownership

LogData elements are stored under a `<Player>`, so each list is that player's log. See [Player IDs](#player-ids) for how players are numbered.

---

## MemoryData (AI Memories)

**Location:** `/Root/Player[@ID]/MemoryList/MemoryData`
**Purpose:** AI decision-making memory system
**Persistence:** Limited historical data for AI behavior

### MemoryData Structure

Each `MemoryData` element represents a memory stored in a player's mind:

```xml
<MemoryData>
  <Type>MEMORYPLAYER_ATTACKED_CITY</Type>
  <Player>1</Player>
  <Turn>60</Turn>
</MemoryData>
```

### MemoryData Fields

| Field         | Type    | Optional | Description                                        |
| ------------- | ------- | -------- | -------------------------------------------------- |
| `Type`        | Enum    | Required | Memory type identifier                             |
| `Turn`        | Integer | Required | Turn when memory was created                       |
| `Player`      | Integer | Optional | Subject player (for MEMORYPLAYER\_\* events)       |
| `Family`      | Enum    | Optional | Subject family (for MEMORYFAMILY\_\* events)       |
| `Religion`    | Enum    | Optional | Subject religion (for MEMORYRELIGION\_\* events)   |
| `CharacterID` | Integer | Optional | Subject character (for MEMORYCHARACTER\_\* events) |
| `Tribe`       | Enum    | Optional | Subject tribe (for MEMORYTRIBE\_\* events)         |
| `City`        | Integer | Optional | Subject city (rarely used)                         |

### MemoryData Event Types and Ownership

**Key Concept:** MemoryData events are stored in a player's MemoryList, representing that **player's perspective/memory**.

#### MEMORYPLAYER\_\* Events

**Ownership:** Uses `<Player>` child element (the opponent/subject)

```xml
<!-- Stored in Player ID="0"'s MemoryList -->
<MemoryData>
  <Type>MEMORYPLAYER_ATTACKED_CITY</Type>
  <Player>1</Player>  <!-- Player 1 is the attacker -->
  <Turn>63</Turn>
</MemoryData>
```

**Interpretation:** Player 0 remembers that Player 1 attacked a city on turn 63.

**Common MEMORYPLAYER\_\* Types:**

- `MEMORYPLAYER_ATTACKED_CITY`: Opponent attacked our city
- `MEMORYPLAYER_ATTACKED_UNIT`: Opponent attacked our unit
- `MEMORYPLAYER_CAPTURED_CITY`: Opponent captured a city

#### MEMORYTRIBE/FAMILY/RELIGION\_\* Events

**Ownership:** Uses owner `Player[@ID]` (the viewer/experiencer)

```xml
<!-- Stored in Player ID="0"'s MemoryList -->
<MemoryData>
  <Type>MEMORYTRIBE_ATTACKED_UNIT</Type>
  <Tribe>TRIBE_RAIDERS</Tribe>  <!-- NO <Player> child -->
  <Turn>63</Turn>
</MemoryData>
```

**Interpretation:** Player 0 experienced Raiders attacking their units on turn 63.

**Note:** These events have **NO `<Player>` child element** - the owner is implicit from the MemoryList location.

**Common Types:**

- `MEMORYTRIBE_ATTACKED_UNIT`: Tribe attacked our unit
- `MEMORYFAMILY_FOUNDED_CITY`: Family founded a city
- `MEMORYFAMILY_SLAVE_REVOLT_1`: Family had slave revolt
- `MEMORYFAMILY_MARRIED_INTO_ROYAL_LINE`: Family married into royalty
- `MEMORYRELIGION_OUR_AMBITION`: Our religion triggered ambition
- `MEMORYRELIGION_FUNERAL_RITES`: Religion held funeral rites
- `MEMORYRELIGION_SPREAD_RELIGION`: Religion spread

#### MEMORYCHARACTER\_\* Events

**Ownership:** Uses owner `Player[@ID]`

```xml
<MemoryData>
  <Type>MEMORYCHARACTER_UPGRADED_RECENTLY</Type>
  <CharacterID>64</CharacterID>
  <Turn>65</Turn>
</MemoryData>
```

**Common Types:**

- `MEMORYCHARACTER_UPGRADED_RECENTLY`: Character upgraded
- `MEMORYCHARACTER_SPOUSE_TOO_EXPENSIVE`: Marriage too expensive

### MemoryData Count

Typical counts in a 69-turn game:

- Player 0: 53 total MemoryData entries
- Player 1: 56 total MemoryData entries

### Entity Field Usage Statistics

From a sample 53-entry MemoryList:

- `Player` field: 30/53 (56%)
- `Tribe` field: 12/53 (22%)
- `Family` field: 4/53 (7%)
- `Religion` field: 4/53 (7%)
- `CharacterID` field: Varies
- `City` field: Rare

---

## Character Element

**Location:** `/Root/Character[@ID]`
**Count:** Variable (example: 101 characters in a 69-turn game)

### Character Attributes

```xml
<Character
  ID="0"
  BirthTurn="-20"
  Player="-1"
  Gender="GENDER_FEMALE"
  FirstName="NAME_HELDICA"
  Seed="18046197664312680090">
```

**Key Attributes:**

- `ID`: Unique character identifier (0-based)
- `BirthTurn`: Turn when born (negative = before game start)
- `Player`: Owner player ID (-1 = no owner, barbarian, or dead)
- `Gender`: `GENDER_MALE` or `GENDER_FEMALE`
- `FirstName`: Name identifier (from name database)
- `Seed`: Random seed for character generation

### Character Children

**Sample Structure (first 40 children):**

```xml
<NicknameType>GENDERED_TEXT_NICKNAME_THE_VAN</NicknameType>
<Portrait>CHARACTER_PORTRAIT_VANDAL_FEMA</Portrait>
<NameType>NAME_HELDICA</NameType>
<Level>1</Level>
<DeathTurn>43</DeathTurn>
<Infertile />
<Tribe>TRIBE_VANDALS</Tribe>
<DeathReason>TEXT_TRAIT_SEVERELY_ILL_F</DeathReason>
<Rating>
  <RATING_STRENGTH>3</RATING_STRENGTH>
  <RATING_WISDOM>2</RATING_WISDOM>
  <RATING_CHARISMA>1</RATING_CHARISMA>
  <RATING_DISCIPLINE>2</RATING_DISCIPLINE>
</Rating>
<Stat>0</Stat>
<TraitTurn>
  <TRAIT_SEVERELY_ILL>38</TRAIT_SEVERELY_ILL>
  <TRAIT_WICKED>-20</TRAIT_WICKED>
  <TRAIT_VANDAL>-20</TRAIT_VANDAL>
</TraitTurn>
```

**Key Child Elements:**

- `Level`: Character level/experience
- `DeathTurn`: Turn when died (absent if alive)
- `DeathReason`: Cause of death
- `Tribe`: Associated tribe (for barbarian characters)
- `Rating`: Core stats (Strength, Wisdom, Charisma, Discipline)
- `TraitTurn`: Traits with turn acquired
- `Portrait`: Portrait identifier
- `Infertile`: Boolean flag (present = true)

---

## City Element

**Location:** `/Root/City[@ID]`
**Count:** Variable (example: 14 cities in a 69-turn game)

### City Attributes

```xml
<City
  ID="0"
  TileID="1292"
  Player="1"
  Family="FAMILY_TUDIYA"
  Founded="1">
```

**Key Attributes:**

- `ID`: Unique city identifier (0-based)
- `TileID`: Map tile where city is located
- `Player`: Owner player ID
- `Family`: Founding family
- `Founded`: Turn when city was founded

### City Children (First 40)

```xml
<NameType>CITYNAME_NINEVEH</NameType>
<GovernorID>72</GovernorID>
<Citizens>3</Citizens>
<GrowthCount>7</GrowthCount>
<HurryCivicsCount>4</HurryCivicsCount>
<SpecialistProducedCount>5</SpecialistProducedCount>
<Capital />
<FirstPlayer>1</FirstPlayer>
<LastPlayer>1</LastPlayer>
<YieldProgress>
  <YIELD_FOOD>6</YIELD_FOOD>
  <YIELD_GROWTH>3</YIELD_GROWTH>
  <YIELD_SCIENCE>28</YIELD_SCIENCE>
</YieldProgress>
<YieldOverflow>
  <YIELD_FOOD>0</YIELD_FOOD>
  <YIELD_TRAINING>0</YIELD_TRAINING>
  <YIELD_CIVICS>0</YIELD_CIVICS>
</YieldOverflow>
<UnitProductionCounts>...</UnitProductionCounts>
<ProjectCount>...</ProjectCount>
<LuxuryTurn>...</LuxuryTurn>
<TeamCultureStep>...</TeamCultureStep>
<TeamHappinessLevel>...</TeamHappinessLevel>
<YieldLevel>...</YieldLevel>
<Religion>...</Religion>
<PlayerFamily>...</PlayerFamily>
<TeamCulture>...</TeamCulture>
<EventStoryTurn>...</EventStoryTurn>
<CompletedBuild>...</CompletedBuild>
```

**Key Child Elements:**

- `NameType`: City name identifier
- `GovernorID`: Character ID of governor
- `Citizens`: Population count
- `GrowthCount`: Growth level
- `Capital`: Boolean flag (present = capital city)
- `FirstPlayer`: Original founding player
- `LastPlayer`: Current/last owner player
- `YieldProgress`: Production progress by yield type
- `Religion`: Religious state
- `TeamCulture`: Cultural influence by team

### City location vs territory

Two distinct city↔tile relationships:

| Relationship       | Source                          | Description                         |
| ------------------ | ------------------------------- | ----------------------------------- |
| **City location**  | `City@TileID`                   | The tile where the city center sits |
| **City territory** | `<Tile><CityTerritory>`         | The ID of the city the tile belongs to |

Improvements and specialists live on **tiles**, not cities. To enumerate a city's improvements and specialists, walk the tiles whose `<CityTerritory>` holds that city's ID.

### Extended city sub-elements

Each city carries a handful of structured child elements that decompose
into rows. The TS parser exposes these as separate derivations.

#### `<UnitProductionCounts>` — per-type units built

```xml
<UnitProductionCounts>
  <UNIT_SETTLER>5</UNIT_SETTLER>
  <UNIT_WORKER>1</UNIT_WORKER>
</UnitProductionCounts>
```

Older saves expose only an aggregate `<UnitProductionCount>` element; newer
saves expose only the per-type breakdown. Sum the children if the
aggregate is absent.

#### `<ProjectCount>` — completed projects, per type

```xml
<ProjectCount>
  <PROJECT_TREASURY_1>1</PROJECT_TREASURY_1>
  <PROJECT_LUXURIOUS_DELIGHTS>1</PROJECT_LUXURIOUS_DELIGHTS>
</ProjectCount>
```

Distinct from `<CompletedBuild>` (a log of one-shot project completions).

#### `<LuxuryTurn>` — luxury imports, per resource

```xml
<LuxuryTurn>
  <RESOURCE_FUR>24</RESOURCE_FUR>
  <RESOURCE_AMBER>61</RESOURCE_AMBER>
</LuxuryTurn>
```

Text is the turn the luxury was imported.

#### `<AgentTurn>` / `<AgentCharacterID>` / `<AgentTileID>` — enemy spies

These three siblings each carry per-player children in the `<P.X>` form:

```xml
<AgentTurn><P.1>72</P.1></AgentTurn>
<AgentCharacterID><P.1>568</P.1></AgentCharacterID>
<AgentTileID><P.1>1745</P.1></AgentTileID>
```

Join across all three by `P.X` key to assemble one enemy-agent record per
hostile player.

#### `<TeamCulture>`, `<TeamCultureStep>` and `<TeamHappinessLevel>` — per-team state

All three use the `T.X` keyed form (team-level, not player-level):

```xml
<TeamCulture><T.0>CULTURE_LEGENDARY</T.0></TeamCulture>
<TeamCultureStep><T.0>2</T.0></TeamCultureStep>
<TeamHappinessLevel><T.0>-8</T.0></TeamHappinessLevel>
```

Older saves (2022) expose `<TeamDiscontentLevel>` instead of
`<TeamHappinessLevel>` — fall back to it when the newer name is missing.

`<TeamCultureStep>` is how much a city has grown **past** the top tier: `City.growCulture` (City.cs:6861) increments it once `getNextCulture` has nothing left to promote to, and each step is a victory point the tier itself no longer pays (`Player.countCultureStepVPs`, Player.cs:18556). It is written only for a non-zero value (City.cs:1355), so an absent team is a city that can still promote. 60 of the 9745 `(city, team)` rows across `test-data/saves/` carry one, in 21 of the 116 saves, every one of them 1 or 2; 56 of the 60 sit in the owner team's slot, which is the one `city_statistics.cities[].culture_step` reads (20 saves, 56 of 2769 city rows).

The `T.X` key here is a **team index**, not a turn, and none of the three has a
history form — see [`T{n}` is not always a turn](#tn-is-not-always-a-turn--it-is-sometimes-a-team).

#### `<Religion>` — religions present in the city

```xml
<Religion>
  <RELIGION_JUDAISM />
  <RELIGION_CHRISTIANITY />
  <RELIGION_PAGAN_EGYPT />
</Religion>
```

Self-closing children list every religion with any presence in the city.

### City attribute / child reference

Full reference (XML → conceptual field), including elements covered above
and a handful not yet covered in the children listing.

| Field                    | XML                                                             | Notes                                        |
| ------------------------ | --------------------------------------------------------------- | -------------------------------------------- |
| `xml_id`                 | `ID` attr                                                       | 0-based                                      |
| `tile_xml_id`            | `TileID` attr                                                   | City center location                         |
| `player_xml_id`          | `Player` attr                                                   | NULL when city is in anarchy (`Player="-1"`) |
| `family`                 | `Family` attr                                                   | e.g. `FAMILY_SAITE`                          |
| `founded_turn`           | `Founded` attr                                                  | Turn founded                                 |
| `city_name`              | `NameType` (or `Name`)                                          | e.g. `CITYNAME_WASET`                        |
| `governor_xml_id`        | `GovernorID`                                                    | Character ID                                 |
| `governor_turn`          | `GovernorTurn`                                                  | Turn governor was assigned                   |
| `citizens`               | `Citizens`                                                      |                                              |
| `growth_count`           | `GrowthCount`                                                   | Total historical growth                      |
| `specialist_count`       | `SpecialistProducedCount`                                       | (not `SpecialistCount`)                      |
| `unit_production_count`  | `UnitProductionCount` OR sum of `UnitProductionCounts` children | Version-conditional                          |
| `hurry_civics_count`     | `HurryCivicsCount`                                              |                                              |
| `hurry_money_count`      | `HurryMoneyCount`                                               |                                              |
| `hurry_training_count`   | `HurryTrainingCount`                                            |                                              |
| `hurry_population_count` | `HurryPopulationCount`                                          |                                              |
| `buy_tile_count`         | `BuyTileCount`                                                  |                                              |
| `is_capital`             | `<Capital />`                                                   | self-closing flag                            |
| `first_owner_xml_id`     | `FirstPlayer`                                                   | (not `FirstOwnerPlayerID`)                   |
| `last_owner_xml_id`      | `LastPlayer`                                                    |                                              |

Several plausible-looking fields **do not exist** in the XML and must
not be parsed: `GrowthProgress`, top-level `Agent` (use the
`<AgentTurn>` / `<AgentCharacterID>` / `<AgentTileID>` sibling trio
instead).

A city has no general — its leadership field is `GovernorID`, in the table above. `<GeneralID>` does exist, but as a `<Unit>` child naming the character leading that unit; see [the unit schema](#individual-units-live-inside-tile-not-at-root).

---

## Tile Element

**Location:** `/Root/Tile`
**Count:** All map tiles (example: 2024 tiles)

### Tile Structure

Each `<Tile>` carries an `ID` attribute. `parseTiles` (`src/lib/parser/parsers/tiles.ts`) derives the tile's x and y from it and the root `MapWidth`. The children vary with the tile's contents: terrain, improvements, units, resources, ownership history and more.

### Notable children

- **`<OwnerHistory>`** — turn-keyed ownership trail. See _Format Quirks &
  Parsing Gotchas → Tile ownership history_ below.
- **`<Unit>`** — zero or more unit instances actually on this tile. Full
  schema in _Format Quirks → Individual units live inside `<Tile>`_ below
  and in the canonical parser at `src/lib/parser/parsers/units.ts`.
- **Improvements / specialists** — when present, attached directly to the Tile element (one tile holds at most one improvement and one specialist). `Tile.writeGameXML` writes the improvement as `<Improvement>` (its zType). Beside it, it writes `<Pillaged />` only while the improvement is pillaged, and `<ImprovementCost>` with one child per yield whose cost is non-zero. It writes `<ImprovementBuildTurnsLeft>`, `<ImprovementBuildTurnsOriginal>`, `<ImprovementDevelopTurns>`, `<ImprovementUnitTurns>` and `<ImprovementPillageTurns>` only when non-zero. `<ImprovementBuildTurnsLeft>` is non-zero only while construction is unfinished. `parseTiles` reads `<Improvement>`, `<Pillaged />` and `<ImprovementBuildTurnsLeft>`. Which improvement types are disabled is game-wide, in `<Game><ImprovementDisabled>`.

---

## Tribe Element

**Location:** `/Root/Tribe`
**Count:** Variable (example: 10 tribes, some entries may be empty)

### Tribe Structure

Tribe elements represent barbarian tribes. Each carries an `ID` attribute holding the tribe's zType, such as `ID="TRIBE_GAULS"`.

**Note:** Detailed tribe structure requires further investigation if needed.

---

## Game Element

**Location:** `/Root/Game`
**Count:** 1 (singleton)

### Game Attributes

The Game element has **no attributes** (empty in samples).

### Game Children (First 50)

```xml
<Seed>18046197663754941529</Seed>
<NextUnitID>221</NextUnitID>
<NextCityID>14</NextCityID>
<NextCharacterID>106</NextCharacterID>
<NextOccurrenceID>0</NextOccurrenceID>
<MapClass>MAPCLASS_CoastalRainBasin</MapClass>
<MapSize>MAPSIZE_SMALLEST</MapSize>
<Turn>69</Turn>
<TurnTime>250</TurnTime>
<RecentHumanAttacks>10</RecentHumanAttacks>
<GameOver />
<NoReplay />
<NoFogOfWar />
<TeamTurn>1</TeamTurn>
<PlayerTurn>1</PlayerTurn>
<TeamVictories>...</TeamVictories>
<TeamVictoriesCompleted>...</TeamVictoriesCompleted>
<YieldPrice>...</YieldPrice>
<YieldPriceTurn>...</YieldPriceTurn>
<YieldPriceHistory>...</YieldPriceHistory>
<ReligionFounded>...</ReligionFounded>
<ReligionHeadID>...</ReligionHeadID>
<ReligionHolyCity>...</ReligionHolyCity>
<ImprovementDisabled>...</ImprovementDisabled>
<ReligionFounder>...</ReligionFounder>
<FamilyClass>...</FamilyClass>
<TribeConflictTurn>...</TribeConflictTurn>
<TribeDiplomacyTurn>...</TribeDiplomacyTurn>
<TribeDiplomacyBlock>...</TribeDiplomacyBlock>
<TribeWarScore>...</TribeWarScore>
<TeamConflictTurn>...</TeamConflictTurn>
<TeamDiplomacyTurn>...</TeamDiplomacyTurn>
<TeamDiplomacyBlock>...</TeamDiplomacyBlock>
<TeamWarScore>...</TeamWarScore>
<TribeContact>...</TribeContact>
<TeamContact>...</TeamContact>
<TribeDiplomacy>...</TribeDiplomacy>
<TeamDiplomacy>...</TeamDiplomacy>
```

**Key Elements:**

- `Seed`: Game random seed
- `NextUnitID`, `NextCityID`, `NextCharacterID`: Next available IDs for entities
- `Turn`: Current turn number
- `TurnTime`: Turn timer duration
- `TeamTurn`, `PlayerTurn`: Current team/player turn index
- `GameOver`, `NoReplay`, `NoFogOfWar`: Game state flags
- `ReligionFounded`, `ReligionHeadID`, `ReligionHolyCity`: Religion state
- `TribeConflictTurn`, `TeamConflictTurn`: Conflict tracking
- `TribeDiplomacy`, `TeamDiplomacy`: Diplomatic relationships

---

## Key Concepts and Gotchas

### Player IDs

`Player@ID` is 0-based, and `ID="0"` is a valid player. `parsePlayers` (`src/lib/parser/parsers/players.ts`) stores the value as is, in `xmlId`. Player references elsewhere in the save, such as `City@Player`, `<OwnerHistory>` values and `<MemoryData><Player>`, use the same index. `-1` means no player, as [Sentinel values](#sentinel-values) describes.

### Data Sources - No Overlap

**MemoryData Events** (limited historical data):

- Character/diplomatic memories for AI decision-making
- Event types: `MEMORYPLAYER_*`, `MEMORYFAMILY_*`, etc.
- Location: `Player/MemoryList/MemoryData`

**LogData Events** (event logs):

- The permanent list keeps the permanent types for the whole game. The turn list holds recent entries of every type. See [LogData retention](#logdata-retention).
- Event types: `LAW_ADOPTED`, `TECH_DISCOVERED`, `GOAL_STARTED`, etc.
- Location: `Player/PermanentLogList/LogData`, `Player/TurnLogList/LogData` and `Player/ChatLogList/LogData`

**No overlap:** Different event type namespaces, different purposes.

### Memory Event Ownership

**Key Concept:** MemoryData events are stored in a player's MemoryList, representing that player's perspective/memory.

**Player ID Assignment:**

1. **MEMORYPLAYER\_\* events**: Use `<Player>` child element (the opponent/subject)
   - Example: If Becked's memory says "MEMORYPLAYER_ATTACKED_CITY Player=1", it means Becked remembers Fluffbunny (Player 1) attacking a city

2. **MEMORYTRIBE/FAMILY/RELIGION\_\* events**: Use owner `Player[@ID]` (the viewer)
   - Example: If Becked's memory says "MEMORYTRIBE_ATTACKED_UNIT Tribe=Raiders", it means Becked witnessed/experienced Raiders attacking units
   - **No `<Player>` child element** exists for these events

### XML Structure Notes

- Save files are `.zip` archives containing a single `.xml` file
- Extract for inspection: `unzip -p test-data/saves/<save>.zip '*.xml' | head -n 1000`
- Root element contains match metadata as attributes
- Player elements contain turn-by-turn data

---

## Format Quirks & Parsing Gotchas

The save-format-bearing nuggets distilled from the larger 2025 docs cleanup
(see `archive/doc-audit.html`). Each subsection captures a non-obvious behaviour or
invariant that the TS parser at `src/lib/parser/` has either had to handle, or
will when the unparsed XML it points at is wired up.

### Sentinel values

- **`-1`** = "no player / unowned / anarchy / tribal / non-allied". Used across characters, tiles, tribes, and cities (cities being captured serialize with `Player="-1"`). Treat any player reference equal to `-1` as no player.
- **`2147483647`** = AI player (in `AIControlledToTurn`). The active human has
  `0`. **But** in multiplayer, non-active humans have
  `AIControlledToTurn > 0` and are identified by a non-empty `OnlineID`. The
  load-bearing rule is therefore:

  ```
  isHuman = (OnlineID present and non-empty) OR (AIControlledToTurn === 0)
  ```

  Canonical implementation: `parsePlayers` in `src/lib/parser/parsers/players.ts`. The `AIControlledToTurn === 0` shortcut alone misflags every non-active human in a multiplayer save.

### Yields are fixed-point ×10

The game keeps yield quantities as integers in tenths, and the save writes those integers. `Constants.YIELDS_MULTIPLIER` (`Constants.cs`) is 10, so `<YIELD_SCIENCE>215</YIELD_SCIENCE>` is 21.5 science. Per-Ankh divides by 10 here:

- Yield history: `deriveYieldHistory` (`src/lib/parser/derive/yield-history.ts`) divides each `YieldRateHistory` and `YieldTotalHistory` value at the derive step. The blob's yield series hold display values.
- Stockpiles: the frontend divides stockpile amounts by `STOCKPILE_SCALE` (`src/lib/game-detail/economy.ts`).
- Rule code: `src/lib/game-detail/science-techs.ts` reproduces the game's integer arithmetic in tenths and divides only at the end.

### Time-series: sparse turn-keyed elements

Player and game-level history is encoded as `<TX>value</TX>` children, where
only turns whose value changed are recorded:

```xml
<YieldRateHistory>
  <YIELD_SCIENCE>
    <T36>42</T36>
    <T70>58</T70>
  </YIELD_SCIENCE>
</YieldRateHistory>
```

Consumers (charts, deltas) must fill-forward: turn 37's value equals turn 36's
recorded value, not zero.

### `T{n}` is not always a turn — it is sometimes a team

A `T`-prefixed child key means **turn** in the history elements above, but the same syntax is used for **team** indices elsewhere. Misreading one as the other silently invents history that isn't there.

| Shape | Meaning | Elements |
| --- | --- | --- |
| `<T.{n}>` (with dot) | team index | `TeamCulture`, `TeamHappinessLevel`, `TeamCultureStep` |
| `<T{n}>` (no dot) | turn index | `OwnerHistory`, `TerrainHistory`, `VegetationHistory`, `HeightHistory`, `CognomenHistory`, and every `*History` yield/opinion series |
| `<T{n}>` (no dot) | **team index**, values are turns | `RevealedTurn` |

So the dot is a reliable signal for team, but its **absence is not a reliable signal for turn** — `RevealedTurn` is the counterexample. The robust discriminator is the key range: turn-keyed elements have keys running up to the save turn, team-keyed elements stay below the game's team count (0–9 across `test-data/saves/`).

```xml
<TeamCulture><T.1>CULTURE_STRONG</T.1></TeamCulture>   <!-- team 1's culture, NOT turn 1 -->
<RevealedTurn><T0>4</T0><T2>12</T2></RevealedTurn>     <!-- team 0 revealed on turn 4 -->
<OwnerHistory><T37>2</T37></OwnerHistory>              <!-- on turn 37, player 2 took it -->
```

Corollary: city **culture level has no history**. `TeamCulture` is the current value per team, so a city's culture level at an arbitrary past turn is not recoverable.

### Player-keyed elements: `<P.0>` format

Per-player values appear as child elements whose tag name is literally
`P.{playerIndex}`. Used for family/religion opinion histories, unit family
associations, city luxury trade. Example from `parseUnits()`:

```xml
<PlayerFamily>
  <P.0>FAMILY_KOSALA</P.0>
  <P.1>FAMILY_FABIUS</P.1>
</PlayerFamily>
```

Parse by stripping the `P.` prefix and treating the remainder as the player's
XML ID.

### Tile ownership history via `<OwnerHistory>`

Tile ownership is sparse, turn-keyed, with `-1` for unowned:

```xml
<Tile>
  <OwnerHistory>
    <T36>0</T36>   <!-- Turn 36: player 0 took ownership -->
    <T70>1</T70>   <!-- Turn 70: player 1 conquered it -->
    <T95>-1</T95>  <!-- Turn 95: became unowned -->
  </OwnerHistory>
</Tile>
```

Current owner = value at max turn. The tile's _city_ is its own `<CityTerritory>` child, which holds the city's ID.

### Temporal fidelity: what is recoverable at turn N

Feature requests of the form *"show me this table/chart/map for any past turn, not just the final one"* recur often. Whether one is possible is decided entirely by **which of four fidelity tiers** the underlying data sits in. Check the tier before designing the feature; most of these requests die here, and it is cheaper to find out first.

| Tier | Shape | Examples | State at turn N? |
| --- | --- | --- | --- |
| 1 | Dense per-turn scalar (`*History`) | yield rate/total, points, military power, legitimacy, family & religion opinion, yield price, tile owner/terrain/vegetation/height, cognomen | **Yes, exact** |
| 2 | Permanent-list events (`<PermanentLogList>`) | `TECH_DISCOVERED`, `CITY_FOUNDED`, `LAW_ADOPTED`, `CHARACTER_BIRTH`, `RELIGION_FOUNDED` | **Yes, reconstructable** |
| 3 | Turn-list events (`<TurnLogList>` only) | `IMPROVEMENT_FINISHED`, `CITY_PRODUCTION`, `RESOURCE_SHORTFALL` | **No** |
| 4 | Current state only, no turn axis | `<Improvement>`, `<Specialist>`, `<ActiveLaw>`, `TeamCulture`, citizens, units | **No** |

Tiers 2 and 3 are both event-log types. [LogData retention](#logdata-retention) says which list keeps which type.

The tier-1 vs tier-4 split is why the map turn-slider works and other replays don't: tile *ownership* is tier 1, so `reconstruct-map-tiles.ts` can project the final snapshot backwards. Improvements and specialists are tier 4 — a tile carries `<Improvement>IMPROVEMENT_PASTURE</Improvement>` and `<Specialist>SPECIALIST_RANCHER</Specialist>` as bare current values, with no build turn and no history. The save records when a tile changed *hands*, never when it was improved or staffed.

`<Specialist>` is narrower than "the tile's specialist": it is the tile's *stored* specialist. `Tile.writeGameXML` guards the element on `getCurrentSpecialist()` (`Tile.cs:1507`), while `Tile.getSpecialist` (`Tile.cs:6993`) falls back to a free specialist the tile's improvement grants — `hasImprovementFreeSpecialist` (`Tile.cs:10933`) reads the per-tile `mapFreeImprovementSpecialists` dict and requires an *active* improvement. A tile whose only specialist is a free one (the Jerwan Aqueduct gives one to each adjacent farm) therefore writes no `<Specialist>` element at all, and the game counts a specialist the save never names. Per-Ankh derives those at parse time from the baked adjacency rule (`src/lib/parser/derive/free-specialists.ts`); `scripts/bake-specialists.ts`'s header carries the rest of it.

**Worked example — per-turn science source breakdown (assessed 2026-07-19: not possible).** `scienceBreakdown()` in `src/lib/game-detail/science-techs.ts` is end-state by construction, not by omission. Its inputs are tier 4 (improvements, specialists, `<ActiveLaw>`, capital culture level) and it reconciles against the final turn's rate with a signed `other` residual. At turn N: specialist and improvement rows are unrecoverable (tier 4, and tier 3 for their completion events); Constitution needs the urban specialist census; Centralization needs capital culture level, which `TeamCulture` does not historise; Library/Musaeum percentages multiply a base built from those same rows. Only the per-turn science *total* (tier 1) and negative law-upkeep rows survive — so `other` would absorb nearly 100% of the rate and the table would read as a bug. Requesting more saves of the same game is the only real path.

#### Verifying a tier claim

Do not answer tier questions from this doc, from `src/lib/parser/`, or from what the parser happens to read — all three describe our *reading* of the save. Open a save. The corpus lives in `test-data/saves/`, and its README says how to fill it.

```bash
unzip -p test-data/saves/<save>.zip '*.xml' > /tmp/save.xml

# Tier 1: which dense per-turn histories exist?
grep -o '<[A-Za-z_]*History>' /tmp/save.xml | sort | uniq -c | sort -rn

# Tier 4: is the field a bare current-state scalar? (dump a tile that has one)
# Counts STORED specialists only — a free one writes no element (see above).
grep -c '<Specialist>' /tmp/save.xml

# Tier 2 vs 3: which types does <PermanentLogList> keep, and over what span?
# Only that list counts. <TurnLogList> holds every type.
python3 -c "
import re
from collections import defaultdict
d=open('/tmp/save.xml',encoding='utf-8',errors='replace').read()
save_turn=int(re.search(r'<Game>.*?<Turn>(\d+)</Turn>',d,re.S).group(1))
per=defaultdict(list)
for pl in re.finditer(r'<PermanentLogList>(.*?)</PermanentLogList>',d,re.S):
    for b in re.finditer(r'<LogData>(.*?)</LogData>',pl.group(1),re.S):
        t=re.search(r'<Type>([^<]*)</Type>',b.group(1)); n=re.search(r'<Turn>(\d+)</Turn>',b.group(1))
        if t and n: per[t.group(1)].append(int(n.group(1)))
for k,v in sorted(per.items(), key=lambda kv: min(kv[1])):
    print(f'{k:<28} n={len(v):<5} turns {min(v)}-{max(v)}  (save turn {save_turn})')
"
```

A type the script lists is tier 2. A type that appears in the save only under `<TurnLogList>` is tier 3. Older builds kept a different set of permanent types, so check the save's build against [LogData retention](#logdata-retention).

### Greek Diadochi as separate nations

The Hellenistic successor states are encoded as distinct nation values, not
as `NATION_GREECE` + dynasty:

| XML value          | Conceptually      |
| ------------------ | ----------------- |
| `NATION_SELEUCUS`  | Greece, Seleucid  |
| `NATION_PTOLEMY`   | Egypt, Ptolemaic  |
| `NATION_ANTIGONUS` | Greece, Antigonid |

Format-stable across 266 saves spanning 3+ years; the game has not migrated
to a `GREECE + DYNASTY_SELEUCID` shape. UI normalization (if desired)
should happen at query/display time, not at parse time — parse-time
normalization collides with newer saves that may yet adopt the cleaner shape.

### Memory list format changed 2024 → 2025

**2024 format**: five separate lists at the Player level, each with numeric
IDs:

```xml
<MemoryPlayerList>
  <MemoryPlayerData>
    <Type>MEMORYPLAYER_HOSTED_COUNSEL</Type>
    <Player>1</Player>
    <Turn>64</Turn>
  </MemoryPlayerData>
</MemoryPlayerList>
<MemoryFamilyList>
  <MemoryFamilyData>
    <Family>4</Family>      <!-- numeric -->
  </MemoryFamilyData>
</MemoryFamilyList>
```

**2025 format**: one consolidated `MemoryList`, with string names rather than
numeric IDs:

```xml
<MemoryList>
  <MemoryData>
    <Type>MEMORYFAMILY_FOUNDED_CITY</Type>
    <Family>FAMILY_DIDONIAN</Family>  <!-- string -->
  </MemoryData>
</MemoryList>
```

Parser must support both. See `archive/backward-compatibility-memory-parser.md` for
the fallback pattern and full event-type catalogue.

### DLCs vs mods

These are encoded in two different places:

- **Mods** live inside the `Version` Root attribute, as `+`-separated tokens
  after the version number:

  ```
  Version: 1.0.70671+name-every-child1+different-leaders1=-123456
  ```

- **DLCs** live in a separate `<GameContent>` element with self-closing
  children:

  ```xml
  <GameContent>
    <DLC_HEROES_OF_AEGEAN />
    <DLC_THE_SACRED_AND_THE_PROFANE />
  </GameContent>
  ```

A `Version`-string-only DLC parser will report zero DLCs on every save.

The mod token is also the only thing a save says about a mod. There is no flag saying what a mod changed, so a reader that depends on a mod's content has to key on the name: `MODS_WITH_UNBAKED_VICTORY_POINTS` (`src/lib/game-detail/victory-points.ts`) is one, and `TheHill` is the name in it. 32 of the 116 saves in `test-data/saves/` carry at least one token, nearly all of them UI and map mods.

### A mod writes its own elements

A mod that extends a game object writes its own element beside the base one, not inside it. The Hill writes one per player, a sibling of `<Player>` under the same parent, keyed by the same `ID`:

```xml
<Player ID="2" Nation="NATION_ROME">...</Player>
<TheHillPlayer ID="2">
  <PlayerProjectCount>
    <PLAYERPROJECT_KILLED_OPPONENT_UNIT>7</PLAYERPROJECT_KILLED_OPPONENT_UNIT>
    <PLAYERPROJECT_HILL_CITY_CAPTURED>13</PLAYERPROJECT_HILL_CITY_CAPTURED>
  </PlayerProjectCount>
</TheHillPlayer>
```

`TheHillPlayer.writeGameXML` calls the base writer first and then opens its own element; `readGameXML` finds it again through `pNode.ParentNode.SelectSingleNode("TheHillPlayer[@ID='…']")` and throws on a save written without the mod. The element is written for every seat, empty (`<PlayerProjectCount />`) for a seat with no counts — all 3 seats of the one corpus save that carries it.

A `playerProject` is a victory-point source: `setPlayerProjectCount` feeds the project's effect player into `Player.changeEffectPlayerCount`, which is what `Player.countVP` (Player.cs:19230) sums as its third term. The counts are here, but the `<iVP>` that prices them is in the mod's XML, which `Reference/XML/Mods/` does not ship — so a save's own numbers are not enough to reproduce a Hill total, and the mod is in `MODS_WITH_UNBAKED_VICTORY_POINTS` for that reason. (Both methods are in the decompiled mod assembly, `Assembly-CSharp/TheHill/`, not in `Reference/Source`.)

### Culture level is a string enum

A city's culture level is a string constant, not an integer:

| Value                | Rank | `<iVP>` |
| -------------------- | ---- | ------- |
| `CULTURE_WEAK`       | 0    | 1       |
| `CULTURE_DEVELOPING` | 1    | 2       |
| `CULTURE_STRONG`     | 2    | 3       |
| `CULTURE_LEGENDARY`  | 3    | 4       |

Four tiers, and `culture.xml` names no others. The rank is their order there, which is what `cultureRank` (`src/lib/generated/wonders.ts`) resolves a level against; the `<iVP>` is what a city at that tier pays its owner in victory points (`Player.countCultureCities`, Player.cs:18540).

The element is `<TeamCulture>`, per team, documented with `<TeamCultureStep>` above — `City.writeGameXML` writes it at City.cs:1454. There is no `<CultureLevel>`: no writer in the game's source emits that name, and 0 of the 116 saves in `test-data/saves/` carry it.

Read it as a string. `requireInt` (`src/lib/parser/parse-xml.ts`) throws on it, and `optInt` returns null.

### Unit production: version-specific element shape

Older saves expose a single aggregate count:

```xml
<UnitProductionCount>42</UnitProductionCount>
```

Newer saves (2025+) expose only a per-type breakdown:

```xml
<UnitProductionCounts>
  <UNIT_HASTATUS>15</UNIT_HASTATUS>
  <UNIT_SLINGER>9</UNIT_SLINGER>
  <!-- ... -->
</UnitProductionCounts>
```

Parse `UnitProductionCount` first; if absent, sum the children of
`UnitProductionCounts`.

### `FamilyClass` is nested, not a Root child

It looks like it should be a direct child of `<Root>`, but it isn't —
DOM child enumeration misses it. Use a descendants-walk lookup.
The element maps families to archetype constants:

```xml
<FamilyClass>
  <FAMILY_SARGONID>FAMILYCLASS_CHAMPIONS</FAMILY_SARGONID>
  <FAMILY_TUDIYA>FAMILYCLASS_HUNTERS</FAMILY_TUDIYA>
  <FAMILY_ADASI>FAMILYCLASS_PATRONS</FAMILY_ADASI>
</FamilyClass>
```

Known archetype values: `FAMILYCLASS_CHAMPIONS`, `_HUNTERS`, `_PATRONS`,
`_CLERICS`, `_ARTISANS`.

### Individual units live inside `<Tile>`, not at Root

Every save in `test-data/saves/` has `<Unit>` elements inside `<Tile>`, and none directly under `<Root>`. `Unit.writeGameXML` (`Unit.cs`) writes each one:

```xml
<Tile ID="100">
  <Unit ID="1" Type="UNIT_HASTATUS" Player="0" Tribe="NONE" Seed="12345">
    <XP>120</XP>
    <Level>2</Level>
    <CreateTurn>50</CreateTurn>
    <Facing>SW</Facing>
    <OriginalPlayer>0</OriginalPlayer>
    <GeneralID>42</GeneralID>  <!-- only when a general leads the unit -->
    <PlayerFamily><P.0>FAMILY_FABIUS</P.0></PlayerFamily>
    <Promotions>            <!-- acquired -->
      <PROMOTION_STRIKE1 />
    </Promotions>
    <PromotionsAvailable>   <!-- offered at the next promotion -->
      <PROMOTION_TRACKER />
      <PROMOTION_SEABORN />
    </PromotionsAvailable>
  </Unit>
</Tile>
```

The attributes are `ID`, `Type` (`UNIT_*`), `Player`, `Tribe` (`NONE` or `TRIBE_*`) and `Seed`. A tribe's unit has `Player="-1"`.

In `test-data/saves/`, every unit carries `<CreateTurn>`, `<PlayerFamily>`, `<RaidTurn>`, `<QueueList>` and `<AI>`. The writer adds most other children only when they apply, so which ones a unit has depends on its type and state. The children seen across the corpus are `AI`, `Anchored`, `AnchoredTurns`, `Automated`, `BonusEffectUnits`, `CaravanMissionTarget`, `Cooldown`, `CooldownTurns`, `CreateTurn`, `CriticalHit`, `CurrentFormation`, `Damage`, `EffectUnitTurn`, `EventStoryOption`, `EventStoryTurn`, `Facing`, `FormationTurns`, `FortifyTurns`, `Gender`, `GeneralID`, `Level`, `LevelPromotion`, `March`, `Name`, `NameType`, `OriginalPlayer`, `OriginalTribe`, `Pass`, `PlayerFamily`, `Promotions`, `PromotionsAvailable`, `QueueList`, `RaidTurn`, `RebelPlayer`, `Religion`, `ReplacedUnitID`, `RoutChain`, `Sentry`, `Sleep`, `TempHidden`, `TempHiddenTurns`, `TestudoTurns`, `TurnSteps`, `TurnsSinceLastMove`, `Unlimbered`, `UnlimberedTurns` and `XP`.

Notes on the ones readers most often need:

- A unit carries at most one of `<NameType>` and `<Name>`. `<NameType>` holds a name from the game's text table, and `<Name>` holds a custom name its player typed. `Unit.setName` clears the name type, and `Unit.setNameType` clears the custom name (`Unit.cs`). Few units carry either.
- `<Damage>` is written only when it is above 0. The save has no HP element. `Unit.getHP` (`Unit.cs`) returns `getHPMax() - getDamage()`, floored at 0, so a unit's HP comes from `<Damage>`.
- `<XP>` is written only when above 0, and `<Level>` only when above 1.
- `<GeneralID>` is written only when a general leads the unit.
- `<Promotions>` lists the promotions the unit has acquired. `<PromotionsAvailable>` lists the choices offered at the unit's next promotion. `Unit.updatePromotionsAvailable` (`Unit.cs`) rolls them at random, up to `PROMOTIONS_AVAILABLE` (4) of them.

The `<Unit>` elements inside `<LastSeenUnits>` are tile-id/unit-id references in AI state. They share the tag name and nothing else. See [AI Data](#ai-data).

Aggregate counts (`<UnitsProduced>` at the Player level,
`<UnitProductionCounts>` at the City level) are **also** present — they're
for production analytics, not a substitute for the real unit list.

Canonical TS implementation: `src/lib/parser/parsers/units.ts`.

### Character relationships: `RelationshipData`

Each entry in a character's `<RelationshipList>` names the relationship type and the other character:

```xml
<RelationshipList>
  <RelationshipData>
    <Type>RELATIONSHIP_PLOTTING_AGAINST</Type>
    <CharacterID>10</CharacterID>
  </RelationshipData>
</RelationshipList>
```

`RelationshipData.WriteGameXML` (`Structs.cs`) writes these two children, and every entry in `test-data/saves/` has both. `parseCharacterRelationships` (`src/lib/parser/parsers/character-data.ts`) reads the other character from `<CharacterID>`.

### Within-import uniqueness invariant

Each entity appears exactly once per save file. No upstream dedup is required for cities, tiles, units, players, families, religions, etc. — duplicate-detection at upload time runs at the file level, not per-entity.

### Parsing-order constraints (multi-pass)

Several relationships require two-pass parsing or pre-resolution:

- **Character parents** — parents may appear later in the XML than children
  that reference them.
- **`birth_city` on characters** — references a city by XML ID.
- **Ownership history** — interlocks with current Tile.owner derivation.

### Enum cleanup conventions

`formatEnum()` (`src/lib/utils/formatting.ts`) strips a prefix, then title-cases the underscore-separated words. Map class and map size have their own helpers:

- `formatMapClass` (`src/lib/utils/formatting.ts`) strips `MAPCLASS_MapScript` or `MAPCLASS_` and splits the PascalCase rest, so `MAPCLASS_CoastalRainBasin` reads "Coastal Rain Basin".
- `mapSizeLabel` (`src/lib/map-settings.ts`) reads the in-game name from the baked map-size choices, so `MAPSIZE_SMALLEST` reads "Duel".

### Typical save scale

Useful as a budget when sizing memory and choosing batch granularity:

- 5 players, ~449 characters, ~5,476 tiles, ~43 cities per save.
- ~2,700 tiles need city ownership resolution.
- 17–419 unit instances inside `<Tile>` (varies by year / war state).
- Uncompressed XML runs from about 1.5 MB to 29 MB across `test-data/saves/`. DOM parse is fine up to ~20 MB.

### Schema evolution archaeology

The old DuckDB schema's migration log (`schema_migrations` table, v2.0–v2.13)
records what was _learned_ about the format incrementally — each version
bump usually reflects a save-format surprise discovered the hard way:

- **v2.4** — `enabled_dlc` was renamed `enabled_mods` once the
  `Version` attribute was discovered to contain mods only, and a separate
  `enabled_dlc` column was added for `<GameContent>` parsing.
- **v2.7** — Three columns (`growth_progress`, `general_id`, `agent_id`) were removed from the City schema. Dropping them there was right, but the stated reason — that none of the three exists in the XML — holds only for `growth_progress` and a top-level `agent_id`: `<GeneralID>` does exist, as a `<Unit>` child, and a city simply has no general (`GovernorID` is its leadership field).
- **v2.8** — Eight new city columns added once
  `governor_turn`/`hurry_training_count`/`buy_tile_count` were located in
  the actual save XML.
- **v2.9** — Separate tables for project counts, enemy agents, and
  luxuries; also a fallback from `TeamHappinessLevel` to legacy
  `TeamDiscontentLevel` for older saves.
- **v2.10** — Individual unit tables added after Unit instances were
  located inside `<Tile>` (contradicting the earlier "no individual units"
  assumption).
- **v2.13** — `event_logs.data1/data2/data3` changed from INTEGER to
  VARCHAR after string values turned up in real saves.
- **Parser 2.23.0** — `<GeneralID>` is a `<Unit>` child, not the nonexistent city field v2.7 took it for. `Unit.writeGameXML` (`Unit.cs:996`) writes it only when `hasGeneral()` holds — `getGeneralID() != -1` (`Unit.cs:2278`) — so the sentinel never reaches the file and an absent element is a unit nobody leads. The unit is the only side of the link the save records: `Character.writeGameXML` writes no unit id, and a character's own `miUnitID` is reconstructed at load by `Unit.setGeneralID`.
- **Parser 2.24.0** — Two surprises, both about state the save leaves implicit. First, a character's opinion of a player is not in the file in any form: 0 `<Opinion>`, `<OpinionRate>` or `<JobOpinionRate>` elements across the 16 saves in `test-data/saves`, because `Character.writeGameXML` (`Character.cs:832`) never writes `maiOpinionRate` and the game rebuilds every character × player rate immediately after reading the document — `Game.createFromXML` reads inside a `GameInitializingScope`, which is what makes `Character.updateOpinion` (`Character.cs:5465`) early-return during the read, and `postStart()` then calls `updateCharacterOpinionAll()` (`Game.cs:12152`). The same holds for `<Succession>` and `<EffectPlayer>`, also 0 elements and also rebuilt. Anything derived from an opinion has to be recomputed from the inputs, not read. Second, a character has **two** parent pairs: `<BirthFatherID>`/`<BirthMotherID>` and `<FatherID>`/`<MotherID>`, and they are not the same column under two names — 816 `<FatherID>` against 813 `<BirthFatherID>` across the corpus, differing for 17 of its 3,458 characters. The social pair is the one the game's own family-tree walk reads (`Character.getAncestorLevel`, `Character.cs:1567`, follows `father()`/`mother()`), so `isChildOf` and everything built on it answers from `<FatherID>`, not the birth id.
- **Parser 2.25.0** — A unit's effect-unit dictionary — the thing `Unit.modifiedAttack` / `modifiedDefense` (`Unit.cs:6366`) sum — is nowhere in the file, for the same reason an opinion rate is not: the game rebuilds it on every load. `Unit.init` (`Unit.cs:5258`) seeds it from the unit type's own `aeEffectUnit` and `aeUnitTrait`, and `Unit.readGameXML` (`Unit.cs:1263`) re-adds the rest through the same setters — `loadPromotion` for `<Promotions>`, `loadBonusEffectUnit` for `<BonusEffectUnits>`, `setGeneralID` for `<GeneralID>`, `setPlayerFamily` for `<PlayerFamily>`. So the dictionary is derivable from elements the file does carry, and the three this parser version added are the ones that were being read and thrown away. `<PlayerFamily>` is a per-player map (`<P.0>FAMILY_X</P.0>`) and the unit's OWN player's entry is the one `Unit.getFamily` (`Unit.cs:4246`) reads; it appears on every one of the 2,179 tile-nested units across `test-data/saves`, and 1,827 resolve to a family of their own player's. `<BonusEffectUnits>` is on 255 of them (284 rows, 9 distinct effects). The third is not a unit element at all: the game-wide `<Game Advantage=…>` attribute, which `Player.initPlayerEffects` (`Player.cs:15896`) gives to every non-human player, and whose three `ADVANTAGE_PENALTY_*` tiers cost that player's units 5%, 10% or 25% strength. The corpus's six non-NONE values are all bonus tiers, which confer no effect unit — so counting the corpus prices this channel at zero and says nothing about a penalty game. The same version is the first to ship a `map_tiles[]` without `religions`: the parser wrote that array and, once the map's religion overlay went, nothing read it. It stays MINOR rather than MAJOR because no reader loses anything — the field survives on every older blob and no code path consults it either way — and because `PARSER_VERSION`'s major mirrors `FullGameData.version: 2`, so it moves with the envelope or not at all.
- **Parser 2.31.0** — A win in the save is a **team**, and the file never names a winning player. `Game.writeGameXML` writes `<TeamVictories><Team Victory="…">teamId</Team>` (`Game.cs:1314`) out of `mdTeamVictory`, whose key is the `TeamType` that `Game.isWinnerTeam` (`Game.cs:4611`) tests and that `Player.makeDead` asks as `game().isWinnerTeam(getTeam())` (`Player.cs:6740`). The player-to-team map is a different element, and a positional one: `GameParameters.writeGameXML` writes one `<PlayerTeam>` per player in `lPlayerParameters` order (`GameParameters.cs:666`), which is exactly what `Player.getTeam()` reads back (`Player.cs:7431`). `<Player>` carries no `Team` attribute of its own — `Player.writeGameXML` (`Player.cs:2454`) writes `ID`, `Name`, `Email`, `OnlineID`, `CustomReminder`, `Language`, `Nation`, `Dynasty`, `AIControlledToTurn` and `NumLoads`, and no team — so resolving a winner off `@Team` resolves nothing on a modern save. Every one of the 116 saves in `test-data/saves` writes one `<PlayerTeam>` per `<Player ID=>`, and 109 record a winner, all 109 with a team id. None puts two players on one team: one is `TURNSTYLE_TEAMS` and it is a duel, where teams of one make a collapse to a single player accidentally correct. That is why reading the win as one seat survived in the parser until a 2v2 upload reported it (#384), and why the corpus cannot catch the next defect on this path.
- **Parser 2.32.0** — An achievement is in the file in one of two forms, and neither alone is the whole set. `Game.doAchievement` (`Game.cs:15656`) awards a seat by queueing the id (`Player.setAchievementUnlocked`, `Player.cs:5118`), and `Player.writeGameXML` writes whatever is still queued as `<AchievementsUnlocked><Achievement>ZTYPE` (`Player.cs:3371`). The active client drains its own queue (`ClientManager.updateAchievements`, `ClientManager.cs:486`), and the REMOVE_ACHIEVEMENT_UNLOCKED action that follows (`Game.handleAction`, `Game.cs:16807`) pushes a `GameLogType.ACHIEVEMENT` line to the seat's `PermanentLogList` when the platform accepted it. That line carries a turn and **no id**: Data1-4 are empty and the text is `TEXT_GAME_PLAYER_ACHIEVEMENT_UNLOCKED` rendered in the awarding client's language ("Achievement Unlocked: No Undo", "Открыто достижение: Без отмены"), so reading the id back means matching the title per language (`scripts/bake-achievements.ts`). The victory awards `Game.makeWinner` grants land in the queue, because the final save is written before the next drain. Across the 114 saves in `test-data/saves`: 730 queued ids in 74 saves, 303 log lines in 44 (271 English, 32 Russian), 297 of those resolving to an id; the other six are five titles an older build wrote ("Won with No Undo") and one Russian title two achievements share. A logged line means awarded in that game, not first unlocked: one player logs ACHIEVEMENT_PLAY_PLAYBYCLOUD in two matches.
- **Parser 2.33.0** — An event-log row is in the language of the player that logged it, and the file names that language for only some players. `Player.pushLogData` (`Player.cs:15834`) renders a row's text inside `TextManager.LanguageSwitchScoped` for the logging player, so an event the game logs to every player (a wonder's rows, a theology, a world religion's founding) is stored once per language among the players that logged it. The parser's dedup keys on the text, so each language's copy stays a row of its own. `Player.writeGameXML` writes `<Player Language=…>` only when the player's language is not `NONE` (`Player.cs:2464`). For a player without one, `LanguageSwitchScoped` (`TextManager.cs:82`) does not switch, and the row is written in the language of the machine running the game, which the file does not record. Across the 100 saves in `test-data/saves`, 185 of 199 human seats and 1 of 113 AI seats carry a `Language`. In the 58 two-human saves, 903 of the 1,037 rows the game logs to every player were logged only by players with a language, and each is in its loggers' language.
- **Parser 2.34.0** — Which water neighbour a road connects to is a seeded pick, and the seed is in the file. `Tile.shouldDrawRoadConnection` (`Tile.cs:9517`) connects a road tile to water on one edge per run of water around it. It collects the run from the edge it is asked about, up to 3 more edges clockwise and 4 anticlockwise while the neighbour is water, and sorts it by tile id. The edge connects when `new RandomStruct(initSeed()).Next(count)` picks that edge's own neighbour. `ROADS_CONNECT_SALT_WATER_NETWORK` is 1 in `globalsInt.xml`, so sea water counts as well as fresh water. `Tile.writeGameXML` writes the seed as `<InitSeed>` on every tile of a save that is not map-only (`Tile.cs:1078`). It is a `ulong`, and 186,808 of the 365,567 seeds in `test-data/saves` exceed 2^63, so the parser keeps it as a decimal string (`optU64Str`). Builds up to 1.0.62837 write no `InitSeed`, and 7 of the 100 saves are from those builds. The map's port of the `RandomStruct` step (`gameRandomNext`) returns the same values as the game's C# for 405 seeds and every range from 1 to 8.
- **Parser 2.35.0** — Whether a seat took a mercenary event is split across two records, and neither holds the whole answer. `Player.doEventStory` (`PlayerEvent.cs:13989`) writes the current turn to `<AllEventStoryTurn>` each time an event fires, so that element holds the last firing turn and no choice. `Player.makeDecision` (`Player.cs:13962`) adds the chosen option to an `*EventStoryOption` set, which holds the choice and no turn. The parser reads the four sets for the first time and joins them to `<AllEventStoryTurn>` on the event. An event whose accept option is in a set was taken. An event whose accept option is not in a set was declined, or it fired on the save's last turn with the choice still pending. The file does not tell those two apart. A repeated take is counted only per bonus: `Player.doBonus` (`PlayerBonus.cs:5030`) increments `<BonusCount>`, and the parser does not read it. Across the 100 saves in `test-data/saves`, 102 of 312 seats in 68 saves have a mercenary event. They hold 160 offers: 128 taken and 32 not, 3 of the 32 on the save's final turn. Two offers have two accept options taken. The file does not write which unit a unit-class grant gave. `Player.doBonus` (`PlayerBonus.cs:8842`) gets it from `Player.getBonusUnitType` (`PlayerBonus.cs:9097`): the class's first unit, replaced by each later unit of a higher priority whose `TechPrereq` the player has acquired. `Player.makeTechAcquired` (`Player.cs:8507`) logs every tech as `TECH_DISCOVERED`, and `Player.isPermanentGameLog` (`Player.cs:15765`) keeps that type in `<PermanentLogList>`. So the parser recomputes the unit from the techs the seat had by the event's turn. 18 rows are unit-class grants, 14 of them taken, and all 18 resolve to a unit.
- **Parser 2.36.0** — The file ties a theology's establishing player to its religion and turn only through text. `Game.setReligionTheology` (`Game.cs:7055`) pushes a `THEOLOGY_ESTABLISHED` log to every player, with the religion in `Data1` and the theology in `Data2`, and `Player.isPermanentGameLog` (`Player.cs:15765`) keeps it in `<PermanentLogList>`. The establishing player is in none of the data fields. It is the row's `HELP_PLAYER,N` or `HELP_SELECT_PLAYER,N` link, so the parser reads it from the text. The same call increments the player's `<TheologyEstablishedCount>` (`Game.cs:7079`, written by `Player.writeGameXML`, `Player.cs:2650`). That element is a count per theology with no religion and no turn, and the parser does not read it. `<ReligionTheology>` lists only the current theologies, and a theology can be replaced within its tier (the `mbChangeTheology` branch of `Player.doBonus`, `PlayerBonus.cs:6675`), so the logs are also the only record of a replaced one. Across the 100 saves in `test-data/saves`, the logs give 292 entries over 288 current theologies: 3 were replaced and 1 was established a second time, and every entry carries a player link. Separately, the parser had read the adoption count as `<StateReligionChanges>`, which the game never writes. `Player.writeGameXML` writes `<StateReligionChangeCount>` (`Player.cs:2508`), so the count was 0 on every player until this version. 45 of 312 players have a count above 1. `<FamilyReligion>` (`Player.cs:3033`) has 846 entries. 818 belong to a family the parser has a row for. The other 28 belong to families with no head, seat or leaderless-turn entry for that player, and none of them holds a city.

Future format discoveries should be appended here, even though the DuckDB
schema itself is gone.

### DOM memory caution

When using a full-DOM XML parser (`fast-xml-parser`, `roxmltree`, etc.) on
saves, the parsed-tree footprint can reach ~20 MB per file — small per file,
but the old Rust parser had a latent leak via `Box::leak` that compounded
across batch imports. The TS parser runs each upload in a Web Worker and
discards the tree on completion, which sidesteps the class of bug; preserve
that pattern if the worker pipeline is ever refactored.

---

## Appendix: Common Enumerations

### Nations

- `NATION_PERSIA`
- `NATION_GREECE`
- `NATION_ROME`
- `NATION_CARTHAGE`
- `NATION_BABYLON`
- `NATION_EGYPT`
- `NATION_ASSYRIA`
- (and others based on DLC)

### Dynasties

Dynasty IDs follow the pattern `DYNASTY_{NAME}`, e.g.:

- `DYNASTY_CYRUS` (Persia)
- `DYNASTY_DEFAULT`

### Technologies

Tech IDs follow the pattern `TECH_{NAME}`, e.g.:

- `TECH_IRONWORKING`
- `TECH_TRAPPING`
- `TECH_STONECUTTING`
- `TECH_DIVINATION`

### Laws

Law IDs follow the pattern `LAW_{CATEGORY}_{NAME}`, e.g.:

- `LAW_SLAVERY`
- `LAW_ORDERS_LABOR_FORCE`
- `LAW_TRAINING_CONSCRIPTION`
- `LAW_DISCIPLINE_PROMOTION`
- `LAW_SUCCESSION_PRIMOGENITURE`

### Yield Types

- `YIELD_FOOD`
- `YIELD_WOOD`
- `YIELD_STONE`
- `YIELD_IRON`
- `YIELD_CIVICS`
- `YIELD_TRAINING`
- `YIELD_SCIENCE`
- `YIELD_ORDERS`
- `YIELD_GROWTH`
- `YIELD_CULTURE`

### Unit Types

Unit IDs follow the pattern `UNIT_{NAME}`, e.g.:

- `UNIT_SETTLER`
- `UNIT_SCOUT`
- `UNIT_WARRIOR`
- `UNIT_SLINGER`
- `UNIT_SPEARMAN`

### Difficulty Levels

- `DIFFICULTY_MAGNIFICENT`
- (others not observed in sample)

### Game Modes

`GameMode` holds a `GameModeType` value (`Enums.cs`). `gameModeLabel` (`src/lib/map-settings.ts`) has a hand-written label for every value except `NONE`.

- `SINGLE_PLAYER`
- `SINGLE_PLAYER_SIMPLE`
- `NETWORK` (multiplayer)
- `LAN`
- `PLAY_BY_CLOUD`
- `HOTSEAT`
- `SERVER`
- `NONE`

`test-data/saves/` has every value except `SERVER`.

### Victory Types

`victory.xml` defines these:

- `VICTORY_POINTS`
- `VICTORY_TIME`
- `VICTORY_CONQUEST`
- `VICTORY_DOUBLE`
- `VICTORY_AMBITION`
- `VICTORY_ALLIANCE`

The Carthage mods in `Reference/XML/Mods/` add `VICTORY_CAMPAIGN_BRONZE`, `VICTORY_CAMPAIGN_SILVER`, `VICTORY_CAMPAIGN_GOLD` and `VICTORY_CAMPAIGN_EPIC` in their own `victory-add.xml`. Saves in `test-data/saves/` enable all ten.

---

## Document Maintenance

This document should be updated when:

- Game version changes significantly
- New DLC adds new data structures
- New event types are discovered
- Database schema changes require new XML field mappings
