// FullGameData envelope — the cloud-rewrite R2 blob shape.
//
// Composes:
//   1. Auto-generated wire-format types from src/lib/types/ (the existing
//      SharedGameData sub-types — re-exported here so Phase 4 derivations
//      can target a single source of truth).
//   2. New snake_case interfaces for entity arrays not in SharedGameData
//      (characters, families, diplomacy, units, etc. — direct snake-case
//      mirrors of each parser's *ToRow output).
//   3. MatchMetadata + WinnerInfo (the envelope-level metadata).
//   4. The FullGameData envelope itself (spec §3).
//
// References: docs/archive/cloud-rewrite-spec.md §3 ("Data Model" / "R2 Blob Schema").

// ---------- Re-exported wire types (existing SharedGameData fields) ----------

export type { GameDetails } from "../types/GameDetails.js";
export type { PlayerHistory } from "../types/PlayerHistory.js";
export type { PlayerHistoryPoint } from "../types/PlayerHistoryPoint.js";
export type { PlayerInfo } from "../types/PlayerInfo.js";
export type { YieldHistory } from "../types/YieldHistory.js";
export type { YieldDataPoint } from "../types/YieldDataPoint.js";
export type { EventLog } from "../types/EventLog.js";
export type { LawAdoptionHistory } from "../types/LawAdoptionHistory.js";
export type { LawAdoptionDataPoint } from "../types/LawAdoptionDataPoint.js";
export type { PlayerLaw } from "../types/PlayerLaw.js";
export type { TechDiscoveryHistory } from "../types/TechDiscoveryHistory.js";
export type { TechDiscoveryDataPoint } from "../types/TechDiscoveryDataPoint.js";
export type { PlayerTech } from "../types/PlayerTech.js";
export type { PlayerUnitProduced } from "../types/PlayerUnitProduced.js";
export type { CityInfo } from "../types/CityInfo.js";
export type { CityStatistics } from "../types/CityStatistics.js";
export type { ImprovementInfo } from "../types/ImprovementInfo.js";
export type { ImprovementData } from "../types/ImprovementData.js";
export type { MapTile } from "../types/MapTile.js";
export type {
	GameReligion,
	GameReligionTheology,
} from "../types/GameReligion.js";
export type { PlayerWonder } from "../types/PlayerWonder.js";
export type { StoryEvent } from "../types/StoryEvent.js";

// Local imports for use in FullGameData below.
import type { GameDetails } from "../types/GameDetails.js";
import type { PlayerHistory } from "../types/PlayerHistory.js";
import type { YieldHistory } from "../types/YieldHistory.js";
import type { EventLog } from "../types/EventLog.js";
import type { LawAdoptionHistory } from "../types/LawAdoptionHistory.js";
import type { PlayerLaw } from "../types/PlayerLaw.js";
import type { TechDiscoveryHistory } from "../types/TechDiscoveryHistory.js";
import type { PlayerTech } from "../types/PlayerTech.js";
import type { PlayerUnitProduced } from "../types/PlayerUnitProduced.js";
import type { CityStatistics } from "../types/CityStatistics.js";
import type { ImprovementData } from "../types/ImprovementData.js";
import type { MapTile } from "../types/MapTile.js";
import type { GameReligion } from "../types/GameReligion.js";
import type { PlayerWonder } from "../types/PlayerWonder.js";
import type { StoryEvent } from "../types/StoryEvent.js";

// ---------- Match metadata ----------

/**
 * Resolved winner. `winner_team_id` is what the game actually decided — a win
 * is per team (`Game.isWinnerTeam`, `Game.cs:4611`) — and
 * `winner_player_xml_id` is the lowest seat on it, kept because every
 * single-valued winner column and label is derived from one seat. Read the
 * pair through `winningSeats` ($lib/winning-team) rather than comparing a seat
 * against the player id, which marks the other seats on a winning team losers.
 */
export interface WinnerInfo {
	winner_player_xml_id: number;
	winner_team_id: number | null;
	victory_type: string;
}

/**
 * Intermediate winner info pulled from `<TeamVictories>` or `<Victory>` before
 * mapping the team id back to a player. Internal to the match-metadata
 * parser — not part of the FullGameData blob.
 */
export interface RawWinnerInfo {
	team_id: number | null;
	victory_type: string;
}

export interface MatchMetadata {
	xml_game_id: string;
	total_turns: number;
	game_name: string | null;
	// Date the save was written, ISO `YYYY-MM-DD`. Read from the `SaveDate`
	// root attribute, falling back to the timestamp in the save's file name
	// for builds that predate that attribute (see parseEntryNameDate in
	// parsers/match-metadata.ts). Null when neither source has one.
	save_date: string | null;
	game_version: string | null;
	map_width: number | null;
	map_height: number | null;
	map_size: string | null;
	map_class: string | null;
	map_aspect_ratio: string | null;
	map_options: Record<string, string | boolean>;
	// Game-wide option flags that are set, as `zType → true`. PARENT options
	// only — see parseGameOptions for why a sub-option never appears here.
	game_options: Record<string, true>;
	// Improvement zTypes switched off for this game (sorted). Old World enables
	// only a subset of the wonders per game and disables the rest, so this is
	// what makes "buildable here" answerable. Null on saves that carry no
	// <ImprovementDisabled> block — the pool is unknown there, which is not the
	// same claim as the empty list a save with nothing disabled produces.
	// PARSER_VERSION 2.12.0+.
	disabled_improvements: string[] | null;
	game_mode: string | null;
	// The save owner's PROSPERITY tier — what Old World now calls the
	// `DIFFICULTY_*` setting. The headline "Difficulty" is a different thing
	// (`DIFFICULTYMODE_*`), derived at render from this plus the five knobs in
	// setup_parameters and occurrence_levels. The field keeps the save's name.
	difficulty: string | null;
	/**
	 * Every setup parameter the save carries, keyed by the root attribute name
	 * verbatim (`OpponentLevel`, `Advantage`, `TurnScale`, …) — the shape
	 * game_options and map_options already use. PARSER_VERSION 2.28.0+.
	 *
	 * Three-way, and the three answers are different claims: `undefined` is a
	 * blob from before the bag existed, so the setup is UNKNOWN; `{}` is a save
	 * that set no parameter at all; a missing key in a present bag is a
	 * parameter the game left at NONE and so never wrote.
	 *
	 * Replaces the `opponent_level` and `advantage` fields, whose attributes are
	 * now two keys in here. A blob below 2.28.0 therefore has no AI advantage
	 * for the unit card to price until it is reparsed — which is what that
	 * card's own "parsed before the AI advantage was read" caveat already says.
	 */
	setup_parameters?: Record<string, string>;
	/**
	 * `<OccurrenceLevels>` as occurrence class → level — the calamity frequency,
	 * which `GameParameters.GetDifficultyMode` (GameParameters.cs:1907) counts
	 * as part of the difficulty preset. Its own field rather than a
	 * setup_parameters entry because it is an element with per-class children
	 * where the bag is flat scalars. PARSER_VERSION 2.28.0+; `undefined` means
	 * unknown, `{}` means the save set no level.
	 */
	occurrence_levels?: Record<string, string>;
	/**
	 * The SETUP side of the three per-player parameters the save also records a
	 * resolved value for, each indexed by player xml id. `<Player @Nation>` and
	 * `@Dynasty` hold what the game rolled; these hold what the player picked,
	 * which is `RANDOM`/`NONE` on 40 of the 48 player rows in
	 * `test-data/saves/`. An entry is null only on a save that wrote an empty
	 * element — dropping it would shift every later player's value onto the
	 * wrong seat. PARSER_VERSION 2.28.0+; `undefined` means unknown.
	 *
	 * `setup_archetypes` is `[]` on a save whose `<Archetype>` carries fewer
	 * children than players, the one case the game writes a per-player list
	 * short (see `parseMatchMetadata`): an unattributable list rather than a
	 * misattributed one.
	 */
	setup_nations?: (string | null)[];
	setup_archetypes?: (string | null)[];
	setup_dynasties?: (string | null)[];
	/**
	 * The player xml ids the setup flagged HUMAN, from `<Humans>` — which
	 * lists indices, not one entry per seat.
	 *
	 * The authoritative human count, and the only one that answers the
	 * game's question: `Game.isMultiplayer()` is `iNumHumans > 1` over this
	 * list (Game.cs:11957) and `Game.isPlayerHumanOriginal` (Game.cs:14575)
	 * reads it per seat, where `players[].is_human` is our heuristic over
	 * `@OnlineID` / `@AIControlledToTurn` and reads a non-active human as AI
	 * without the OnlineID branch. PARSER_VERSION 2.28.0+; `undefined` means
	 * unknown.
	 */
	setup_humans?: number[];
	victory_conditions: string | null;
	enabled_mods: string | null;
	enabled_dlc: string | null;
	game_over: boolean;
	winner: WinnerInfo | null;
}

// ---------- New entity wire types (snake_case mirrors of *ToRow output) ----------

export interface CharacterInfo {
	xml_id: number;
	first_name: string | null;
	gender: string | null;
	player_xml_id: number | null;
	tribe: string | null;
	family: string | null;
	nation: string | null;
	religion: string | null;
	birth_turn: number;
	death_turn: number | null;
	death_reason: string | null;
	birth_father_xml_id: number | null;
	birth_mother_xml_id: number | null;
	// The SOCIAL parents, from `<FatherID>`/`<MotherID>` — which an adoption or
	// a legitimisation moves away from the birth pair (17 of the 3,458
	// characters in test-data/saves carry a social parent the birth columns
	// don't). They are the pair the game's own family-tree walk reads:
	// `Character.getAncestorLevel` (Character.cs:1567) follows
	// `father()`/`mother()`, so `isChildOf` (`:1613`) and everything built on
	// it answer from these, not from the birth ids. Optional: `undefined` means
	// a blob parsed before PARSER_VERSION 2.24.0, where the social parent is
	// UNKNOWN rather than absent; `null` is the game's own "no parent".
	father_xml_id?: number | null;
	mother_xml_id?: number | null;
	birth_city_xml_id: number | null;
	cognomen: string | null;
	suffix: number;
	archetype: string | null;
	portrait: string | null;
	xp: number;
	level: number;
	// Four Old World character ratings (Wisdom/Charisma/Courage/Discipline),
	// from the character's <Rating> block. Null when absent. PARSER_VERSION 2.8.0+.
	wisdom: number | null;
	charisma: number | null;
	courage: number | null;
	discipline: number | null;
	is_royal: boolean;
	is_infertile: boolean;
	became_leader_turn: number | null;
	abdicated_turn: number | null;
	was_religion_head: boolean;
	was_family_head: boolean;
	nation_joined_turn: number | null;
	// i64 — encoded as a JSON string when present.
	seed: string | null;
}

export interface CharacterTraitInfo {
	character_xml_id: number;
	trait_name: string;
	acquired_turn: number;
	removed_turn: number | null;
}

export interface CharacterRelationshipInfo {
	character_xml_id: number;
	related_character_xml_id: number;
	relationship_type: string;
	relationship_value: number | null;
	started_turn: number | null;
	ended_turn: number | null;
}

export interface CharacterMarriageInfo {
	character_xml_id: number;
	spouse_xml_id: number;
	married_turn: number;
	divorced_turn: number | null;
}

export interface FamilyInfo {
	family_name: string;
	family_class: string;
	player_xml_id: number;
	head_character_xml_id: number | null;
	seat_city_xml_id: number | null;
	turns_without_leader: number;
	// The religion the family follows, from the player's <FamilyReligion>
	// (`Player.writeGameXML`, `Player.cs:3033`). Null for a family that follows
	// none. Optional: `undefined` means a blob parsed before PARSER_VERSION
	// 2.36.0.
	religion?: string | null;
}

/**
 * Snake-case wire shape of a diplomatic relation. Distinct from the camelCase
 * parser type with the same name in `parsers/diplomacy.ts` — when the
 * orchestrator needs both, it imports the parser type with an alias.
 */
export interface DiplomacyRelation {
	entity1_type: string;
	entity1_id: string;
	entity2_type: string;
	entity2_id: string;
	relation: string;
	war_score: number | null;
	last_conflict_turn: number | null;
	last_diplomacy_turn: number | null;
	diplomacy_blocked_until_turn: number | null;
}

export interface UnitInfo {
	xml_id: number;
	tile_xml_id: number;
	unit_type: string;
	player_xml_id: number | null;
	tribe: string | null;
	xp: number | null;
	level: number | null;
	create_turn: number | null;
	facing: string | null;
	original_player_xml_id: number | null;
	// The tribe a mercenary was hired from (<OriginalTribe>); null for a unit
	// the player trained. Optional: absent on blobs before PARSER_VERSION 2.20.0.
	original_tribe?: string | null;
	// The <Character> id of the general leading this unit. The game writes
	// <GeneralID> only for a unit that has one (`Unit.writeGameXML`,
	// Unit.cs:996, gated on `hasGeneral` — `getGeneralID() != -1`,
	// Unit.cs:2278), so three states stay apart: a number is the leading
	// character, `null` is a unit nobody leads, and `undefined` is a blob
	// parsed before PARSER_VERSION 2.23.0, where who leads it is UNKNOWN
	// rather than nobody.
	general_xml_id?: number | null;
	turns_since_last_move: number | null;
	// Accumulated damage; health is its complement (`Unit.getHP`,
	// Unit.cs:2422, is `getHPMax() - getDamage()`). The game writes <Damage>
	// only when it is non-zero, so the parser reads an absent element as 0 and
	// every unit on a blob from PARSER_VERSION 2.22.0+ carries a number.
	// Optional, and `undefined` means exactly one thing: a blob parsed before
	// the field existed, where health is UNKNOWN rather than full.
	damage?: number;
	gender: string | null;
	is_sleeping: boolean;
	current_formation: string | null;
	// i64 — encoded as a JSON string when present.
	seed: string | null;
}

export interface UnitPromotionInfo {
	unit_xml_id: number;
	promotion: string;
	is_acquired: boolean;
}

/**
 * One `<BonusEffectUnits>` entry: an effect unit the unit carries outside its
 * type, its promotions and its general, which `loadBonusEffectUnit`
 * (Unit.cs:4485) re-adds through the PROMOTION channel on load — so it counts
 * toward the unit's attack and defense. PARSER_VERSION 2.25.0+; the array is
 * absent on older blobs, where a unit's bonus effects are UNKNOWN rather than
 * none.
 */
export interface UnitEffectInfo {
	unit_xml_id: number;
	effect: string;
	stacks: number;
}

/**
 * One `<PlayerFamily>` entry: which family a unit belongs to in one player's
 * eyes. The entry for the unit's OWN player is the one `Unit.getFamily`
 * (Unit.cs:4246) reads, and that family's standing with that player is worth
 * −20% to +10% of the unit's strength (`familyOpinion().meEffectUnit`,
 * Unit.cs:4382). PARSER_VERSION 2.25.0+; absent on older blobs.
 */
export interface UnitFamilyInfo {
	unit_xml_id: number;
	player_xml_id: number;
	family: string;
}

/**
 * One map pin — the game's name for a tile marker a player drops
 * (`TEXT_UI_PLACE_MAP_PIN`). Written per player as `<Pings>/<Ping>`, with the
 * kind as an integer index into ping.xml that the parser resolves to a zType.
 * The save holds only the pins alive at its final turn, one per tile per
 * player, each carrying the turn it was placed. PARSER_VERSION 2.30.0+;
 * absent on older blobs. See parsers/pings.ts for the rest.
 */
export interface PingInfo {
	player_xml_id: number;
	/** PING_NOTE, PING_IMPROVEMENT, … — resolved from the save's integer. */
	ping_type: string;
	turn: number;
	/** Null for the tile-less pin the game permits (`canPingTile` on -1). */
	tile_xml_id: number | null;
	/** The author's text, or null when they typed none. */
	text: string | null;
	/**
	 * An improvement zType, or one of the sentinel names the writer spells out
	 * (GENERIC, ROAD, URBAN) — the `IMPROVEMENT_` prefix is what tells them
	 * apart. Null on a pin that names no improvement.
	 */
	improvement: string | null;
}

/**
 * One tech a player CHOSE, with the cards passed over in the same draw
 * (Player.TechPathHistory). `alternates` is never empty — a draw with nothing
 * else in it records no pair, and so no row. Order across a player's rows is
 * the order the draws happened, the only ordering the save gives: it records
 * no turn against a choice. PARSER_VERSION 2.16.0+; absent on older blobs.
 */
export interface TechChoiceInfo {
	player_xml_id: number;
	tech: string;
	alternates: string[];
}

/**
 * One project a player completed, with its whole-game count — the Player
 * node's ProjectsProduced map. PARSER_VERSION 2.13.0+; absent on older blobs.
 */
export interface ProjectProducedInfo {
	player_xml_id: number;
	project: string;
	count: number;
}

export interface PlayerResourceInfo {
	player_xml_id: number;
	yield_type: string;
	amount: number;
}

export interface PlayerGoalInfo {
	player_xml_id: number;
	goal_xml_id: number;
	goal_type: string;
	leader_character_xml_id: number | null;
	started_turn: number;
	completed_turn: number | null;
	failed_turn: number | null;
	max_turns: number | null;
	progress: number;
	goal_state: string | null;
}

/**
 * One achievement a player earned in this game, whichever of the save's two
 * records it came from (derive/player-achievements.ts). `turn` is the turn of
 * the log line that recorded its delivery, and null for an id the save still
 * held queued, since the queue records no turn. One row per player and
 * achievement. PARSER_VERSION 2.32.0+; absent on older blobs.
 */
export interface PlayerAchievementInfo {
	player_xml_id: number;
	achievement: string;
	turn: number | null;
}

/**
 * One mercenary event a player was offered, and whether they took the unit
 * (derive/mercenary-events.ts). The events are the ones the mercenary bake
 * lists: an option grants the chooser units through a bonus flagged
 * `bMercenaryUnit`. One row per event in the player's `<AllEventStoryTurn>`,
 * or one per accept option chosen where the save records more than one.
 *
 * `turn` is the last turn the event fired. `unit_type` is the unit granted.
 * For a grant of a unit class (`unit_class`, a BONUSUNITCLASS_*), it is the
 * unit the class resolves to from the player's techs at `turn`. It is null
 * for an offer not taken whose event has more than one accept option.
 * `units` is how many one take granted, 0 when not taken. A player that took
 * the same accept option more than once still has one row. PARSER_VERSION
 * 2.35.0+; absent on older blobs.
 */
export interface MercenaryEventInfo {
	player_xml_id: number;
	event: string;
	turn: number;
	taken: boolean;
	unit_type: string | null;
	unit_class: string | null;
	units: number;
}

/**
 * One filled council seat at the final turn, from the Player node's
 * `<CouncilCharacter>` map. PARSER_VERSION 2.24.0+; absent on older blobs,
 * where who sits on a council is UNKNOWN rather than nobody. A seat nobody
 * holds is simply not written, so every row here is a filled seat.
 */
export interface PlayerCouncilInfo {
	player_xml_id: number;
	/** COUNCIL_* zType — the seat. */
	position: string;
	character_xml_id: number;
}

export interface MemoryInfo {
	player_xml_id: number;
	memory_type: string;
	turn: number;
	target_player_xml_id: number | null;
	target_character_xml_id: number | null;
	target_family: string | null;
	target_tribe: string | null;
	target_religion: string | null;
}

export interface TileVisibilityInfo {
	tile_xml_id: number;
	team_id: number;
	revealed_turn: number;
	visible_owner_player_xml_id: number | null;
}

export interface FamilyOpinionEntry {
	player_xml_id: number;
	family_name: string;
	turn: number;
	opinion: number;
}

export interface ReligionOpinionEntry {
	player_xml_id: number;
	religion_name: string;
	turn: number;
	opinion: number;
}

export interface YieldPriceEntry {
	turn: number;
	yield_type: string;
	price: number;
}

/**
 * One entry per (tile, turn-of-ownership-change). Drives the map replay.
 * Derived from `<OwnerHistory>` on each Tile element; see Phase 4
 * `derive/tile-ownership-history.ts`.
 */
export interface TileOwnershipEntry {
	tile_xml_id: number;
	turn: number;
	owner_player_xml_id: number | null;
}

/**
 * The turn an ownership entry's change actually happened on.
 *
 * `<OwnerHistory>` is not written when a tile changes hands. `updateHistory`
 * (`Tile.cs:10889`) records `getOwner()` under `game().getTurn()`, and it runs
 * from `Tile.doTurn` (`Tile.cs:10979`) — reached from `Game.doTurn`, which
 * `incrementTurn` (`Game.cs:3180`) calls only after `setTurn(getTurn() + 1)`.
 * So a capture or a border expansion during turn N is first observed, and
 * written, under key N+1. Every reader of `turn` has to undo that, which is
 * what this is for.
 *
 * Measured over `test-data/saves/` (12 saves): all 282 cities' centre tiles
 * first appear at exactly `founded_turn + 1`, with no exceptions, and the
 * lowest key in any of them is 2 — so the shift never reaches turn 0. The
 * sibling terrain and vegetation histories need no such correction:
 * `setTerrain` writes `setTerrainTurn(game().getTurn(), …)` at change time
 * (`Tile.cs:3420`).
 */
export function ownershipChangeTurn(recordedTurn: number): number {
	return recordedTurn - 1;
}

/**
 * Player xml_id → nation lookup, sparse. Cloud-only sidecar consumed by the
 * runtime map-turn-slider reconstruction (see
 * `src/lib/game-detail/reconstruct-map-tiles.ts`) to resolve
 * `tile_ownership_history.owner_player_xml_id` → owning nation. The wire
 * `PlayerInfo` does not carry xml_id (it's a desktop-shared type), so this
 * sidecar fills the gap.
 */
export interface PlayerNationEntry {
	player_xml_id: number;
	nation: string | null;
}

/**
 * Cloud-side per-player roster, in XML order. Its consumers include:
 *
 *   1. Upload modal picker (spec §8) — filters where `is_human === true`,
 *      pre-checks the row whose `online_id` matches one of the uploader's
 *      known ids (captured from prior uploads), else the save owner. Submits
 *      selected `player_index`es back to the server as
 *      `uploader_player_indexes`.
 *
 *   2. Worker `/v1/games` POST — iterates the full roster to insert one
 *      `player_summaries` row per player, with `is_uploader` flagged on
 *      indexes the picker submitted.
 *
 * Cloud-only sidecar: the desktop-shared `PlayerInfo` carries neither
 * `xml_id` nor `online_id`. PARSER_VERSION 2.2.0+.
 */
export interface PlayerRosterEntry {
	player_index: number; // 0-based, matches XML Player ID
	player_name: string;
	nation: string | null;
	is_human: boolean;
	online_id: string | null;
	// Whoever's perspective the save was written from — `<?ActivePlayer?>`,
	// falling back to the single human in the roster (see `resolveSaveOwner`
	// in parsers/players.ts). True on at most one entry, and on none when a
	// multi-human save carries no PI. It is who SAVED the file, not who is
	// uploading it, so the picker reaches for it only when the uploader's own
	// known ids say nothing — see `defaultSelection` in upload-helpers.ts.
	// PARSER_VERSION 2.27.0+.
	is_save_owner: boolean;
	// The seat's team, from the save's `<Team><PlayerTeam>` list
	// (`GameParameters.cs:666`) — the same value `Player.getTeam()`
	// (`Player.cs:7431`) reads, and so the team space `Game.isWinnerTeam`
	// (`Game.cs:4611`) tests. It is what lets a win be read per team rather
	// than per seat; see `winningSeats` ($lib/winning-team). Null only when
	// the save wrote no `<Team>` block — all 116 saves in test-data/saves/
	// write one `<PlayerTeam>` per `<Player>`. PARSER_VERSION 2.31.0+.
	team_id: number | null;
	// The seat's language, a LANGUAGE_* type, which `Player.writeGameXML`
	// (`Player.cs:2464`) writes only when the player has one. It is the
	// language the seat's event-log rows are written in: `Player.pushLogData`
	// (`Player.cs:15834`) switches to it, and a seat with none gets the
	// language of the machine running the game. Null for such a seat.
	// PARSER_VERSION 2.33.0+.
	language: string | null;
}

// ---------- The envelope ----------

export interface FullGameData {
	version: 2;
	parser_version: string;
	created_at: string;

	match_metadata: MatchMetadata;

	// The original share-blob fields (SharedGameData), plus later additive
	// fields placed beside the field they extend rather than appended below.
	game_details: GameDetails;
	player_history: PlayerHistory[];
	yield_history: YieldHistory[];
	event_logs: EventLog[];
	law_adoption_history: LawAdoptionHistory[];
	current_laws: PlayerLaw[];
	tech_discovery_history: TechDiscoveryHistory[];
	completed_techs: PlayerTech[];
	// Per player, each tech they CHOSE and the cards passed over in that draw
	// (Player.TechPathHistory). Empty for saves older than the Old World
	// release that started recording it, and for blobs parsed before 2.16.0.
	tech_choices: TechChoiceInfo[];
	units_produced: PlayerUnitProduced[];
	city_statistics: CityStatistics;
	improvement_data: ImprovementData;
	map_tiles: MapTile[];
	game_religions: GameReligion[];
	player_wonders: PlayerWonder[];

	// Fields new to the cloud rewrite (spec §3 lines 790–806), plus later
	// additive fields placed on the same principle.
	tile_ownership_history: TileOwnershipEntry[];
	player_nations: PlayerNationEntry[];
	player_roster: PlayerRosterEntry[];
	characters: CharacterInfo[];
	character_traits: CharacterTraitInfo[];
	character_relationships: CharacterRelationshipInfo[];
	character_marriages: CharacterMarriageInfo[];
	families: FamilyInfo[];
	family_opinion_history: FamilyOpinionEntry[];
	religion_opinion_history: ReligionOpinionEntry[];
	diplomacy: DiplomacyRelation[];
	units: UnitInfo[];
	unit_promotions: UnitPromotionInfo[];
	// Declared optional for a reason the required arrays don't have (`pings`
	// below is the third): an ABSENT array and an EMPTY one are different
	// claims for these, and both are reachable. A blob from before 2.25.0
	// carries neither array, while a freshly parsed save can carry an empty
	// one, as a turn-1 save with no families founded and no bonus effects
	// granted does. The unit card reads the difference (see `combatGaps`), so
	// the compiler has to keep it.
	unit_effects?: UnitEffectInfo[];
	unit_families?: UnitFamilyInfo[];
	player_resources: PlayerResourceInfo[];
	projects_produced: ProjectProducedInfo[];
	player_goals: PlayerGoalInfo[];
	player_achievements: PlayerAchievementInfo[];
	mercenary_events: MercenaryEventInfo[];
	player_councils: PlayerCouncilInfo[];
	story_events: StoryEvent[];
	memory_data: MemoryInfo[];
	yield_price_history: YieldPriceEntry[];
	tile_visibility: TileVisibilityInfo[];
	// Optional on the same grounds as `unit_effects` above, and the same two
	// states: absent on a blob parsed before 2.30.0, empty on a fresh parse of
	// a save whose players dropped no pins — 55 of the 116 saves in
	// test-data/saves/. The map's Pins layer gates on the difference, since a
	// blob that can't answer is not a game with nothing to show.
	pings?: PingInfo[];
}

/**
 * Build-time constant. Bumped per §10 rules: PATCH for value-changing bug
 * fixes, MINOR for additive fields, MAJOR for breaking schema changes.
 * Initial value `2.0.0` mirrors `FullGameData.version: 2`.
 */
export const PARSER_VERSION = "2.36.0";
