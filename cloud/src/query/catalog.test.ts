import { describe, expect, it } from "vitest";
import {
	MAX_DIMENSIONS,
	SOURCES,
	serializeCatalog,
	sourceByKey,
	type QuerySource,
	type Reach,
} from "./catalog";

// The catalog is the allowlist, so what is guarded here is the properties that
// make it one — not the contents, which are curated and expected to grow.

// The reaches that need a seat in scope.
const SEAT_REACHES = new Set<Reach>(["player", "identity", "opponent"]);

describe("the catalog's shape", () => {
	it("keys every source uniquely", () => {
		const keys = SOURCES.map((s) => s.key);
		expect(new Set(keys).size).toBe(keys.length);
	});

	it("lists the sources by group then label, alphabetically", () => {
		// This order *is* the picker's: the builder renders the list as it
		// arrives, so a source appended to SOURCE_DEFS would otherwise land
		// out of order, or — worse — open a second heading with a name an
		// earlier group already used. Alphabetical both levels down, which
		// also makes the first entry `games`: the draft a visitor with no URL
		// gets reads `catalog.sources[0]` (selection.ts).
		const order = SOURCES.map((s) => [s.group, s.label] as const);
		const sorted = [...order].sort(
			(a, b) =>
				a[0].localeCompare(b[0], "en") || a[1].localeCompare(b[1], "en"),
		);
		expect(order).toEqual(sorted);
	});

	for (const source of SOURCES) {
		describe(source.key, () => {
			it("keys its dimensions, measures and filters uniquely", () => {
				for (const list of [
					source.dimensions.map((d) => d.key),
					source.measures.map((m) => m.key),
					source.filters.map((f) => f.key),
				]) {
					expect(new Set(list).size, list.join(",")).toBe(list.length);
				}
			});

			it("offers at least one measure", () => {
				// A source with no measure is a source no selection can name:
				// every selection is an aggregate.
				expect(source.measures.length).toBeGreaterThan(0);
			});

			it("only reaches a seat where it has a player_index", () => {
				const seatish = [
					...source.dimensions.filter((d) => SEAT_REACHES.has(d.reach)),
					...source.measures.filter(
						(m) => m.reach === "player" || m.unit === "seat",
					),
					...source.filters.filter((f) => SEAT_REACHES.has(f.reach)),
				];
				if (!source.joinsPlayer) expect(seatish).toEqual([]);
			});

			it("names its own alias in every source-local expression", () => {
				// A source-local entry written against the wrong alias would
				// compile — SQLite would resolve it against a joined table —
				// and answer a different question.
				const local = [
					...source.dimensions.filter((d) => d.reach === "source"),
					...source.filters.filter((f) => f.reach === "source"),
				];
				for (const entry of local) {
					expect(entry.sql, entry.key).toContain(`${source.alias}.`);
				}
			});

			it("keys an event on the match rather than on the save", () => {
				// Both players uploading one match makes two rows in every one
				// of these tables, so an `event` count that led with game_id
				// would report a tournament's wonders twice over.
				expect(source.eventKeySql).toContain("g.xml_game_id");
				expect(source.eventKeySql).not.toContain("g.game_id");
			});
		});
	}
});

describe("the serialized catalog", () => {
	const wire = serializeCatalog();
	const json = JSON.stringify(wire);

	it("carries no column expressions", () => {
		// The half of every entry that must never leave the Worker. A
		// serializer that spread the entry instead of picking fields would
		// hand a client the schema — and `sql` is also what a future reader
		// would be tempted to trust from the wire.
		expect(json).not.toContain('"sql"');
		expect(json).not.toContain("COALESCE");
		expect(json).not.toContain("SELECT");
		expect(json).not.toContain("user_online_ids");
	});

	it("names no PII column", () => {
		// A source key is a table name by design, so this is about the columns
		// the catalog could have exposed and does not.
		for (const forbidden of ["online_id", "discord_id", "email"]) {
			expect(json, forbidden).not.toContain(forbidden);
		}
	});

	it("covers every source", () => {
		expect(wire.sources.map((s) => s.key)).toEqual(SOURCES.map((s) => s.key));
	});

	it("names a picker group on every source", () => {
		// The picker has no ungrouped slot to fall back to — `SelectOptions` is
		// a list of groups or a list of bare options, not a mix — so a blank
		// group is a source that renders nowhere.
		for (const s of wire.sources) {
			expect(s.group.length, s.key).toBeGreaterThan(0);
		}
	});

	it("publishes the bounds a client has to respect", () => {
		expect(wire.limits.max_dimensions).toBe(MAX_DIMENSIONS);
		expect(wire.limits.max_rows).toBeGreaterThan(wire.limits.default_rows);
	});

	it("declares the identity dimensions' extra columns", () => {
		const seats = wire.sources.find((s) => s.key === "player_summaries");
		const player = seats?.dimensions.find((d) => d.key === "player");
		expect(player?.key_columns).toEqual(["player_id", "player_slug"]);
		const opponent = seats?.dimensions.find((d) => d.key === "duel_opponent");
		expect(opponent?.key_columns).toEqual([
			"duel_opponent_id",
			"duel_opponent_slug",
		]);
	});

	it("offers the game grouping on every source, and no filter for it", () => {
		for (const s of wire.sources) {
			expect(
				s.dimensions.find((d) => d.key === "game")?.key_columns,
				s.key,
			).toContain("game_id");
			expect(
				s.filters.map((f) => f.key),
				s.key,
			).not.toContain("game");
		}
	});

	it("carries the rosters it was handed", () => {
		// Both rosters are read from D1 by the handler and passed in, because a
		// tournament's name and an account's display name are the filter values
		// this side knows and the client does not. An account's avatar comes with
		// its name — the client has no way to build that URL — and a tournament
		// has no picture, which is the asymmetry the optional `icon` carries.
		const withRosters = serializeCatalog({
			tournament: [{ value: "abc", label: "Spring Open" }],
			player: [
				{
					value: "O-1ONgvfrVql0yVJiATyh",
					label: "Siontific",
					icon: "https://cdn.discordapp.com/avatars/1/abc.png",
				},
			],
		});
		expect(withRosters.rosters.tournament).toEqual([
			{ value: "abc", label: "Spring Open" },
		]);
		expect(withRosters.rosters.player).toEqual([
			{
				value: "O-1ONgvfrVql0yVJiATyh",
				label: "Siontific",
				icon: "https://cdn.discordapp.com/avatars/1/abc.png",
			},
		]);
	});

	it("serves an empty roster map when handed none", () => {
		// What a failed roster read falls back to: the filter takes a typed
		// token, which is what it took before it had a roster.
		expect(wire.rosters).toEqual({});
	});

	it("names a vocabulary on every filter a picker can offer values for", () => {
		// The two halves of the vocabulary split, checked together so a filter
		// can't quietly lose its roster: a zType column names one the client
		// resolves against `src/lib/generated/`, and the tournament names the
		// one served above. What is left without a vocabulary is a number, a
		// date, a boolean, or genuinely free text.
		const TYPED = new Set(["number", "date", "boolean", "text"]);
		for (const source of SOURCES) {
			for (const filter of source.filters) {
				if (TYPED.has(filter.type)) continue;
				expect(filter.vocabulary, `${source.key}.${filter.key}`).toBeTruthy();
			}
		}
	});
});

describe("sourceByKey", () => {
	it("resolves a known source", () => {
		expect(sourceByKey("wonder_events")?.label).toBe("Wonders built");
	});

	it("refuses anything else", () => {
		expect(sourceByKey("games; DROP TABLE games")).toBeNull();
		expect(sourceByKey("")).toBeNull();
	});
});

describe("reachability", () => {
	const games = sourceByKey("games") as QuerySource;

	it("keeps the seat grain out of the games source", () => {
		// Joining games to seats would weight a per-game average by roster
		// size without saying so, which is the whole reason the grain is a
		// property of the source rather than of the question.
		expect(games.dimensions.map((d) => d.key)).not.toContain("nation");
		expect(games.measures.map((m) => m.key)).not.toContain("seats");
	});

	it("gives a seat-grain source the games dimensions too", () => {
		const seats = sourceByKey("player_summaries") as QuerySource;
		expect(seats.dimensions.map((d) => d.key)).toContain("map_class");
		expect(seats.filters.map((f) => f.key)).toContain("tournament");
	});

	it("offers the player and duel opponent filters exactly where a seat can be named", () => {
		// Both compile to an owner joined on `ps.player_index`, which needs
		// `ps` in scope. A source with no player_index cannot put it there, so
		// each filter has to follow the same reachability rule its dimension
		// does rather than being offered everywhere the dimension's label is.
		// `duel_opponent` is offered on the same sources as `player`.
		for (const key of ["player", "duel_opponent"]) {
			for (const source of SOURCES) {
				const hasDimension = source.dimensions.some((d) => d.key === key);
				const hasFilter = source.filters.some((f) => f.key === key);
				expect(hasFilter, `${source.key}.${key}`).toBe(hasDimension);
				expect(hasFilter, `${source.key}.${key}`).toBe(source.joinsPlayer);
			}
		}
	});
});
