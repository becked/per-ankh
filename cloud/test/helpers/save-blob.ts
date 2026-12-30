// Minimum-valid upload fixture for /v1/games tests.
//
// `buildUploadFormData` constructs a FormData body that passes
// `FullGameDataSchema` (cloud/src/schemas/game.ts) plus the gates
// `handleGameUpload` enforces (game_over=true, two-human roster,
// non-empty parts). Tournament tests need exactly two humans and a
// recorded winner so the tournament-link block can derive a slot
// winner from the save.
//
// The "ZIP" part is a real archive holding a stub save XML: the worker
// hashes it for dedup, and opens it only to blank each `<Player>` Email
// when serving it to someone other than its owner
// (cloud/src/player-email.ts). To avoid collisions across tests, every
// fixture gets a unique `nonce` written into the XML.

import { zipSync } from "fflate";
import { nanoid } from "nanoid";

const PARSER_VERSION = "2.4.0";

// Nation per roster index. Every seat gets a distinct nation so that anything
// keyed on nation rather than player index — derivePlayerSummary's
// `cities_total`, the per-nation stats rows — attributes to the seat that owns
// it. The first three are load-bearing: tests that predate the wider roster
// assume player 0 is Egypt, player 1 Rome, and the `aiPlayer` seat Greece.
// A roster larger than this list is a fixture-authoring error.
const NATIONS = [
	"NATION_EGYPT",
	"NATION_ROME",
	"NATION_GREECE",
	"NATION_PERSIA",
	"NATION_ASSYRIA",
	"NATION_BABYLONIA",
	"NATION_CARTHAGE",
	"NATION_KUSH",
	"NATION_AKSUM",
	"NATION_HITTITE",
	"NATION_MAURYA",
	"NATION_TAMIL",
	"NATION_YUEZHI",
] as const;

// The yield series a share blob carries, mirroring SHARE_YIELD_TYPES in
// src/lib/parser/derive/yield-history.ts. Cloud keeps its own copies of
// frontend-derived data rather than importing across the package boundary.
// Order is load-bearing: a series' position offsets its values, so no two of
// the sixteen curves in a bundle carry the same numbers and a chart wired to
// the wrong column fails loudly.
const YIELD_TYPES = [
	"YIELD_SCIENCE",
	"YIELD_CIVICS",
	"YIELD_TRAINING",
	"YIELD_GROWTH",
	"YIELD_CULTURE",
	"YIELD_HAPPINESS",
	"YIELD_ORDERS",
	"YIELD_FOOD",
	"YIELD_MONEY",
	"YIELD_DISCONTENT",
	"YIELD_IRON",
	"YIELD_STONE",
	"YIELD_WOOD",
	"YIELD_MAINTENANCE",
] as const;

// The two stock series (military_power, legitimacy) come from player_history
// rather than yield_history. These keep their values clear of the yields' range
// and of each other, for the same reason the yield offsets exist.
const MILITARY_POWER_OFFSET = 100;
const LEGITIMACY_OFFSET = 200;

// Character xml_ids for seeded rulers, one per player index. Clear of the
// city_id range so a mis-keyed lookup can't land on a real row.
const RULER_XML_ID_BASE = 1000;

// games.save_date when a fixture doesn't ask for one. A fixed date, so a
// fixture that cares when it was played has to say — see daysAgo below.
const DEFAULT_SAVE_DATE = "2026-01-01";

// A `saveDate` relative to now, for the fixtures the recency window cuts on
// (cloud/src/games-scope.ts — periodCutoff). The window is measured from the
// clock, so a fixture dated by a literal passes or fails by its own vintage:
// DEFAULT_SAVE_DATE falls inside the 12-month window today and outside it next
// year, with nothing in the suite to say so.
//
// Whole days back, not months. Subtracting months is the arithmetic
// periodCutoff exists to get right — setUTCMonth alone rolls 31 February
// forward to 3 March — and a fixture helper reproducing the very defect the
// code under test guards against would be dating the window with a date it had
// quietly moved. Days have no such edge, so a caller clears a boundary by
// choosing an offset well away from it rather than by trusting the arithmetic.
export const daysAgo = (days: number): string =>
	new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

export interface UploadFixtureOpts {
	// player_index of the winning human. Restricted to the first two seats,
	// which is every seat in the default two-human shape; a wider or narrower
	// roster is `humans` below. Pass null for a save that records completion
	// with no winner — very old saves do, and handleGameUpload gates only on
	// game_over. Every player_summaries.is_winner is then 0, which is what the
	// aggregator reads as an undecided game.
	readonly winnerIndex: 0 | 1 | null;
	// Salt written into the stub save XML so two fixtures produce
	// distinct file_hash values; defaults to a fresh nanoid.
	readonly nonce?: string;
	// The `Email` attribute of each human seat's `<Player>` in the stub save
	// XML, by seat index. Seats past the end of the list get Email="", which
	// is what a save with no address carries, so the default archive is
	// served to every downloader as stored.
	readonly playerEmails?: readonly string[];
	// Defaults to "0" (player_index of the first human). Pass null
	// to send the observer-mode sentinel. Pass a number to override.
	readonly uploaderIndex?: number | null;
	// Override the blob's parser_version. Defaults to PARSER_VERSION
	// below. Must be in KNOWN_PARSER_VERSIONS (cloud/src/schemas/game.ts)
	// — bump those when adding a new value. Used by reimport tests that
	// need to produce a newer version than an earlier upload.
	readonly parserVersion?: string;
	// Number of humans in the roster, seated at indexes 0..humans-1. Defaults
	// to 2 (the standard tournament-match shape). Pass 1 to build a single-human
	// save — used by the bye-upload test, which checks the worker rejects a
	// one-human save against a bye match with WRONG_HUMAN_COUNT; with humans=1
	// the only valid winnerIndex is 0. Larger values model a multiplayer save,
	// where the per-seat derived rows multiply (see the family-stats param-cap
	// test). Capped at NATIONS.length.
	readonly humans?: number;
	// Wonder-stats inputs (see cloud/test/integration/games/wonder-stats.test.ts).
	// `wonders` seeds player_wonders — a null nation marks a build whose builder
	// the parser couldn't resolve. `disabledImprovements` seeds the game-level
	// list parser 2.12.0 captures; omit it to model an older blob, which carries
	// no wonder pool at all.
	readonly wonders?: ReadonlyArray<{
		player_id: number;
		wonder: string;
		completed_turn: number;
		nation?: string | null;
	}>;
	// Cities seeded into city_statistics — one seed feeding both the culture
	// levels that gate wonder eligibility (wonder-stats tests) and the family
	// city footprint (family-stats tests). Defaults mark the city as founded by
	// its owner on turn 5; pass `capturedFrom` to model a city taken from
	// another player (which keeps its original founding turn).
	readonly cities?: ReadonlyArray<{
		owner: number;
		cultureLevel?: string;
		familyClass?: string | null;
		foundedTurn?: number;
		isCapital?: boolean;
		capturedFrom?: number;
	}>;
	readonly disabledImprovements?: readonly string[];
	// Per-turn series → game_player_turn rows, via yield_history +
	// player_history. Omitted, a fixture produces no turn rows at all: the
	// bundle's yieldCurves comes back empty and nationAvgPoints has no
	// final_points to read.
	readonly turns?: ReadonlyArray<{
		readonly player: number;
		// One value per turn, from turn 1. Each yield's rate is the value plus
		// that yield's index in YIELD_TYPES and its cumulative the running sum;
		// points takes the value as-is, military_power and legitimacy take it
		// offset clear of the yields.
		readonly values: readonly number[];
	}>;
	// Market prices → yield_price_history, which the indexer prices the GDP
	// basket from. Omitted, the blob carries none and gdp_per_turn stays NULL —
	// which is a save the game recorded no prices for, not a GDP of zero.
	//
	// Prices are raw, as the save stores them: money ×10,000 (PRICE_SCALE), so
	// 40_000 is 4 money. Only turns where a price moved need an entry; the
	// pricer forward-fills.
	readonly prices?: ReadonlyArray<{
		readonly turn: number;
		readonly yieldType: string;
		readonly price: number;
	}>;
	// Law adoptions → law_events, behind both lawTiming and openingLaws.
	// Succession laws are accepted and worth passing: the aggregator drops them
	// from both charts, which is only observable if a fixture supplies one.
	readonly laws?: ReadonlyArray<{
		readonly player: number;
		readonly law: string;
		readonly turn: number;
	}>;
	// Completed techs → tech_events (techFirst, techTiming). A turn-1 tech is
	// the nation's starting grant rather than a research choice and the
	// aggregator excludes it, so a fixture that wants a first-tech row
	// researches past turn 1.
	readonly techs?: ReadonlyArray<{
		readonly player: number;
		readonly tech: string;
		readonly turn: number;
	}>;
	// Units trained → player_units_produced, one row per (seat, unit type).
	// Omitted, a fixture produces no production rows at all, which is a save
	// whose seats trained nothing rather than a missing section — the blob
	// field is required, so it is an empty array either way.
	readonly units?: ReadonlyArray<{
		readonly player: number;
		readonly unitType: string;
		readonly count: number;
	}>;
	// Achievements earned → player_achievements (parser 2.32.0+). Omitted, the
	// blob carries no array at all, which is what a blob parsed before 2.32.0
	// looks like; a null turn is an id the save still held queued.
	readonly achievements?: ReadonlyArray<{
		readonly player: number;
		readonly achievement: string;
		readonly turn: number | null;
	}>;
	// Hands of tech cards → tech_draws (parser 2.16.0+). Omitted, the blob
	// carries no array at all, which is what a blob parsed before 2.16.0 looks
	// like.
	readonly techChoices?: ReadonlyArray<{
		readonly player: number;
		readonly tech: string;
		readonly alternates: readonly string[];
	}>;
	// Units on the map at the end of the save → promotion_picks. A null player is
	// a tribe's unit. `promotions` are the ones it has, and `dealt` the ones it
	// could take next. `effects` are the ones it was given without a promotion.
	// Omitted, the blob carries none of the three arrays.
	readonly unitsOnMap?: ReadonlyArray<{
		readonly player: number | null;
		readonly unitType: string;
		readonly level?: number;
		readonly promotions?: readonly string[];
		readonly dealt?: readonly string[];
		readonly effects?: readonly string[];
	}>;
	// Leaves `unit_effects` out of the blob, as parsers before 2.25.0 did.
	readonly omitUnitEffects?: boolean;
	// Mercenary events offered → mercenary_events (parser 2.35.0+). Omitted,
	// the blob carries no array at all, which is what a blob parsed before
	// 2.35.0 looks like.
	readonly mercenaryEvents?: ReadonlyArray<{
		readonly player: number;
		readonly event: string;
		readonly turn: number;
		readonly taken: boolean;
		readonly unitType: string | null;
		readonly unitClass: string | null;
		readonly units: number;
	}>;
	// The player's starting ruler → player_summaries.starting_ruler_archetype
	// and .starting_ruler_traits. An archetype is itself a trait — the game
	// records it as a self-named TRAIT_*_ARCHETYPE — so it is stamped on the
	// character and repeated in its trait list the way a real save carries it,
	// and the leader charts split the two apart again.
	readonly rulers?: ReadonlyArray<{
		readonly player: number;
		readonly archetype: string;
		readonly traits?: readonly string[];
	}>;
	// games.save_date, which the calendar heatmap and favorite_day_of_week read.
	// Defaults to DEFAULT_SAVE_DATE, so a fixture wanting two weekdays asks.
	readonly saveDate?: string;
	// Human seats the save records with an empty `OnlineID`.
	// `Player.writeGameXML` writes the attribute unconditionally
	// (Player.cs:2446), so a seat that has no id carries `""` rather than
	// omitting it — a LAN or hotseat seat, 4 of them on human seats in
	// production. The id is what links a seat to an account, so an empty one
	// must link nothing (captureOnlineIds, cloud/src/online-ids.ts).
	readonly emptyOnlineIdSeats?: readonly number[];
	// Human seats the save records with no `Nation` attribute at all — the game
	// writes it only `if (hasNation())` (Player.cs:2453). A claimed one stores
	// a NULL `games.user_nation` beside a live `is_uploader` row, which is the
	// pair the re-import claim guard has to tell apart.
	readonly nationlessSeats?: readonly number[];
	// Append a non-human player after the humans (index 2 in the default
	// two-human shape). The wonder stats count only human builders, so an AI
	// build has to be visible to the eligibility gate — a wonder it finished is
	// off the board for the humans in that game.
	readonly aiPlayer?: boolean;
	// Team id per seat index, as the save's `<Team><PlayerTeam>` list gives it
	// (PlayerRosterEntry.team_id, 2.31.0+). Omit it to model a blob below that
	// version, which carries no team at all and so resolves a win to the one
	// seat `winnerIndex` names. Supply it — `[0, 0, 1, 1]` is a 2v2 — and the
	// winner's team becomes `winner_team_id`, which is what makes every seat
	// on it a winner. One entry per seat; a shorter list is a fixture-authoring
	// error.
	readonly teams?: readonly number[];
	// Setup attributes merged into both copies of the setup bag over the
	// default `OpponentLevel` — `TurnStyle` for the turn-order columns. The
	// default bag carries no style, which models a save that recorded none.
	readonly setupParameters?: Readonly<Record<string, string>>;
	// The save's `@_GameMode`, which becomes `games.game_mode`: how the
	// players connected (`NETWORK`, `PLAY_BY_CLOUD`, `HOTSEAT`, `LAN`), and so
	// whether a duel was played apart (remoteGameModeSql). Defaults to a value
	// that is none of those.
	readonly gameMode?: string;
	// The save's identity and progress, for challenge-map tests: a map is a
	// turn-1 save that isn't over, and a run of it carries the map's
	// xml_game_id at a later turn. Defaults model a finished 100-turn match
	// with a fresh GameId per fixture.
	readonly match?: {
		readonly xmlGameId?: string;
		readonly totalTurns?: number;
		readonly gameOver?: boolean;
	};
}

export async function buildUploadFormData(
	opts: UploadFixtureOpts,
): Promise<FormData> {
	const nonce = opts.nonce ?? nanoid(16);
	const humans = opts.humans ?? 2;

	const blob = buildMinimalGameBlob(
		opts.winnerIndex,
		opts.parserVersion,
		humans,
		opts,
	);
	const jsonBytes = new TextEncoder().encode(JSON.stringify(blob));
	const gzippedJson = await gzip(jsonBytes);

	const zipBytes = buildSaveZip(nonce, humans, opts.playerEmails);

	const form = new FormData();
	form.set(
		"data",
		new Blob([gzippedJson], { type: "application/octet-stream" }),
		"data.json.gz",
	);
	form.set(
		"save",
		new Blob([zipBytes], { type: "application/zip" }),
		"save.zip",
	);
	const uploaderIndex =
		opts.uploaderIndex === undefined ? 0 : opts.uploaderIndex;
	form.set("uploader_player_index", JSON.stringify(uploaderIndex));
	return form;
}

// The ZIP a buildUploadFormData form posts as its `save` part.
export async function postedSaveZip(form: FormData): Promise<Uint8Array> {
	return new Uint8Array(await (form.get("save") as Blob).arrayBuffer());
}

// The entry's modification time, fixed so the same fixture always gives the
// same archive bytes. A local-time Date because fflate writes the DOS time
// with the local-time getters.
const SAVE_ZIP_MTIME = new Date(2026, 0, 1, 12, 0, 0);

// A save ZIP the way the game writes one: a single XML entry, UTF-8 with a
// BOM, and one `<Player>` per human seat. It carries nothing the parsed blob
// is built from.
export function buildSaveZip(
	nonce: string,
	humans: number,
	playerEmails: readonly string[] = [],
): Uint8Array {
	const players = Array.from(
		{ length: humans },
		(_, i) =>
			`  <Player ID="${i}" Name="" Email="${playerEmails[i] ?? ""}" OnlineID="">\r\n` +
			`    <Nation>${NATIONS[i]}</Nation>\r\n  </Player>\r\n`,
	).join("");
	const xml =
		"\ufeff" +
		`<?xml version="1.0" encoding="utf-8"?>\r\n<Root GameId="${nonce}">\r\n` +
		players +
		"</Root>";
	return zipSync({
		[`OW-Save-${nonce}.xml`]: [
			new TextEncoder().encode(xml),
			{ level: 6, mtime: SAVE_ZIP_MTIME },
		],
	});
}

function buildMinimalGameBlob(
	winnerIndex: 0 | 1 | null,
	parserVersion: string | undefined,
	humans: number,
	opts: UploadFixtureOpts,
): Record<string, unknown> {
	// One seat per human at indexes 0..humans-1, then the optional AI seat
	// immediately after them. A single-human save (a bye) has just Player 0.
	const seats = Array.from({ length: humans }, (_, i) => ({
		index: i,
		isHuman: true,
	})).concat(opts.aiPlayer ? [{ index: humans, isHuman: false }] : []);
	// Both seat lists come off the same `<Player>` node in a real save, so a
	// missing `Nation` is missing from both.
	const nationless = new Set(opts.nationlessSeats ?? []);
	const emptyOnlineId = new Set(opts.emptyOnlineIdSeats ?? []);
	const nationOf = (index: number): string | null =>
		nationless.has(index) ? null : NATIONS[index];
	const teams = opts.teams;
	if (teams && teams.length !== seats.length) {
		throw new Error(
			`save-blob fixture: teams has ${teams.length} entries for ${seats.length} seats`,
		);
	}
	const teamOf = (index: number): number | null => teams?.[index] ?? null;
	// A win is per team. With no `teams` the blob carries no team id and
	// `winningSeats` falls back to the single resolved seat, which is what
	// every fixture predating this option relies on.
	const winnerTeamId = winnerIndex === null ? null : teamOf(winnerIndex);
	const players = seats.map((s) => ({
		player_name: `Player ${s.index}`,
		nation: nationOf(s.index),
		is_human: s.isHuman,
		legitimacy: 50,
		state_religion: null,
	}));
	const playerRoster = seats.map((s) => ({
		player_index: s.index,
		player_name: `Player ${s.index}`,
		nation: nationOf(s.index),
		is_human: s.isHuman,
		// Only humans carry an OnlineID; the worker links the uploader's. An
		// empty string is what a human seat without one carries.
		online_id: !s.isHuman
			? null
			: emptyOnlineId.has(s.index)
				? ""
				: `steam:${String(s.index + 1).padStart(15, "0")}`,
		...(teams ? { team_id: teamOf(s.index) } : {}),
	}));
	// yield_history / player_history — the indexer pivots these back into one
	// game_player_turn row per (player, turn).
	const turnSeries = opts.turns ?? [];
	const yieldHistory = turnSeries.flatMap((t) =>
		YIELD_TYPES.map((yieldType, seriesIdx) => {
			let running = 0;
			return {
				player_id: t.player,
				yield_type: yieldType,
				data: t.values.map((v, turnIdx) => {
					const rate = v + seriesIdx;
					running += rate;
					return { turn: turnIdx + 1, rate, cumulative: running };
				}),
			};
		}),
	);
	const playerHistory = turnSeries.map((t) => ({
		player_id: t.player,
		history: t.values.map((v, turnIdx) => ({
			turn: turnIdx + 1,
			points: v,
			military_power: v + MILITARY_POWER_OFFSET,
			legitimacy: v + LEGITIMACY_OFFSET,
		})),
	}));

	// law_adoption_history is grouped per player, and its synthetic start/end
	// points carry a null law_name — only named adoptions become law_events.
	const laws = opts.laws ?? [];
	const lawAdoptionHistory = [...new Set(laws.map((l) => l.player))].map(
		(player) => ({
			player_id: player,
			data: laws
				.filter((l) => l.player === player)
				.map((l) => ({ turn: l.turn, law_count: 1, law_name: l.law })),
		}),
	);

	// One royal per seeded ruler, on the throne from turn 0. derivePlayerSummary
	// takes the earliest became_leader_turn as the starting ruler, then the
	// traits stamped on it by turn 1.
	const rulers = opts.rulers ?? [];

	const saveDate = opts.saveDate ?? DEFAULT_SAVE_DATE;
	const xmlGameId = opts.match?.xmlGameId ?? nanoid(12);
	const totalTurns = opts.match?.totalTurns ?? 100;
	const gameOver = opts.match?.gameOver ?? true;

	return {
		version: 2,
		parser_version: parserVersion ?? PARSER_VERSION,
		created_at: new Date().toISOString(),
		match_metadata: {
			xml_game_id: xmlGameId,
			total_turns: totalTurns,
			game_name: "Test Match",
			save_date: saveDate,
			game_version: "1.0.0",
			map_width: 80,
			map_height: 52,
			map_size: "MAPSIZE_DUEL",
			map_class: "MAPCLASS_OPEN",
			game_mode: opts.gameMode ?? "GAMEMODE_NORMAL",
			difficulty: "LEVEL_THE_GREAT",
			setup_parameters: {
				OpponentLevel: "LEVEL_THE_GREAT",
				...opts.setupParameters,
			},
			// A points victory is enabled, which is what makes the fixture's
			// points series mean something: `final_points` is `countVP` over the
			// end state, and only a game that can be won on points gets one.
			victory_conditions: "VICTORY_POINTS+VICTORY_AMBITION",
			enabled_mods: null,
			enabled_dlc: null,
			game_over: gameOver,
			winner:
				winnerIndex === null
					? null
					: {
							winner_player_xml_id: winnerIndex,
							winner_team_id: winnerTeamId,
							victory_type: "VICTORY_AMBITION",
						},
		},
		game_details: {
			match_id: 1,
			game_name: "Test Match",
			save_date: saveDate,
			total_turns: totalTurns,
			map_size: "MAPSIZE_DUEL",
			map_class: "MAPCLASS_OPEN",
			game_mode: opts.gameMode ?? "GAMEMODE_NORMAL",
			difficulty: "LEVEL_THE_GREAT",
			setup_parameters: {
				OpponentLevel: "LEVEL_THE_GREAT",
				...opts.setupParameters,
			},
			winner_player_id: winnerIndex,
			winner_name: winnerIndex === null ? null : "Player " + winnerIndex,
			winner_civilization: winnerIndex === null ? null : NATIONS[winnerIndex],
			winner_victory_type: winnerIndex === null ? null : "VICTORY_AMBITION",
			// Only a 2.12.0+ blob carries this; omitting it models an older save,
			// which leaves the game out of the wonder-eligibility denominator.
			...(opts.disabledImprovements
				? { disabled_improvements: [...opts.disabledImprovements] }
				: {}),
			players,
		},
		player_history: playerHistory,
		yield_history: yieldHistory,
		yield_price_history: (opts.prices ?? []).map((p) => ({
			turn: p.turn,
			yield_type: p.yieldType,
			price: p.price,
		})),
		event_logs: [],
		law_adoption_history: lawAdoptionHistory,
		current_laws: [],
		tech_discovery_history: [],
		completed_techs: (opts.techs ?? []).map((t) => ({
			player_id: t.player,
			player_name: `Player ${t.player}`,
			nation: NATIONS[t.player],
			tech: t.tech,
			completed_turn: t.turn,
		})),
		// The wire shape deriveUnitsProduced emits
		// (src/lib/parser/derive/units-produced.ts): the seat's name and nation
		// travel with each row, though the indexer drops both — player_summaries
		// already holds them.
		units_produced: (opts.units ?? []).map((u) => ({
			player_id: u.player,
			player_name: `Player ${u.player}`,
			nation: NATIONS[u.player],
			unit_type: u.unitType,
			count: u.count,
		})),
		city_statistics: {
			cities: (opts.cities ?? []).map((c, i) => ({
				city_id: i + 1,
				city_name: `CITYNAME_TEST_${i}`,
				// The current owner's nation, not a fixed one — a real save can't
				// have a city flying a nation nobody at that index plays.
				owner_nation: NATIONS[c.owner],
				owner_player_xml_id: c.owner,
				first_owner_player_xml_id: c.capturedFrom ?? c.owner,
				founded_turn: c.foundedTurn ?? 5,
				culture_level: c.cultureLevel ?? null,
				is_capital: c.isCapital ?? false,
				family_class: c.familyClass ?? null,
			})),
		},
		improvement_data: {},
		map_tiles: [],
		game_religions: [],
		player_wonders: (opts.wonders ?? []).map((w) => ({
			player_id: w.player_id,
			player_name: `Player ${w.player_id}`,
			// The parser leaves nation null when it can't resolve the builder.
			nation: w.nation === undefined ? "NATION_EGYPT" : w.nation,
			wonder: w.wonder,
			completed_turn: w.completed_turn,
		})),
		tile_ownership_history: [],
		player_nations: [],
		// Read by derivePlayerSummary (cloud/src/derive-player-summary.ts).
		// FullGameDataSchema accepts these as looseObject pass-through, but
		// summary derivation iterates them unconditionally — empty arrays
		// keep the derivation happy without seeding meaningful per-player
		// data (which isn't relevant to tournament-link tests).
		// The player's families, mirrored from the seeded cities: a class the
		// player holds a city of is a class they run. player_summaries
		// .family_classes (and so familyByNation) is derived from this list, not
		// from the cities themselves. A captured city doesn't add a family.
		families: [
			...new Map(
				(opts.cities ?? [])
					.filter((c) => c.familyClass && c.capturedFrom === undefined)
					.map((c) => [
						`${c.owner}|${c.familyClass}`,
						{
							family_name: `FAMILY_TEST_${c.familyClass}`,
							family_class: c.familyClass,
							player_xml_id: c.owner,
						},
					]),
			).values(),
		],
		characters: rulers.map((r) => ({
			xml_id: RULER_XML_ID_BASE + r.player,
			player_xml_id: r.player,
			is_royal: true,
			became_leader_turn: 0,
			death_turn: null,
			archetype: r.archetype,
		})),
		character_traits: rulers.flatMap((r) =>
			[r.archetype, ...(r.traits ?? [])].map((trait) => ({
				character_xml_id: RULER_XML_ID_BASE + r.player,
				trait_name: trait,
				acquired_turn: 1,
			})),
		),
		player_roster: playerRoster,
		...(opts.achievements
			? {
					player_achievements: opts.achievements.map((a) => ({
						player_xml_id: a.player,
						achievement: a.achievement,
						turn: a.turn,
					})),
				}
			: {}),
		...(opts.techChoices
			? {
					tech_choices: opts.techChoices.map((c) => ({
						player_xml_id: c.player,
						tech: c.tech,
						alternates: c.alternates,
					})),
				}
			: {}),
		...(opts.unitsOnMap
			? {
					units: opts.unitsOnMap.map((u, i) => ({
						xml_id: i + 1,
						unit_type: u.unitType,
						player_xml_id: u.player,
						level: u.level ?? null,
					})),
					unit_promotions: opts.unitsOnMap.flatMap((u, i) => [
						...(u.promotions ?? []).map((promotion) => ({
							unit_xml_id: i + 1,
							promotion,
							is_acquired: true,
						})),
						...(u.dealt ?? []).map((promotion) => ({
							unit_xml_id: i + 1,
							promotion,
							is_acquired: false,
						})),
					]),
					...(opts.omitUnitEffects
						? {}
						: {
								unit_effects: opts.unitsOnMap.flatMap((u, i) =>
									(u.effects ?? []).map((effect) => ({
										unit_xml_id: i + 1,
										effect,
										stacks: 1,
									})),
								),
							}),
				}
			: {}),
		...(opts.mercenaryEvents
			? {
					mercenary_events: opts.mercenaryEvents.map((m) => ({
						player_xml_id: m.player,
						event: m.event,
						turn: m.turn,
						taken: m.taken,
						unit_type: m.unitType,
						unit_class: m.unitClass,
						units: m.units,
					})),
				}
			: {}),
	};
}

async function gzip(data: Uint8Array): Promise<Uint8Array> {
	const cs = new CompressionStream("gzip");
	const writer = cs.writable.getWriter();
	writer.write(data);
	writer.close();
	const reader = cs.readable.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	while (true) {
		const { done, value } = await reader.read();
		if (done) break;
		chunks.push(value);
		total += value.byteLength;
	}
	const out = new Uint8Array(total);
	let offset = 0;
	for (const c of chunks) {
		out.set(c, offset);
		offset += c.byteLength;
	}
	return out;
}
