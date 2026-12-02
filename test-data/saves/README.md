# Test save files

A local corpus of real Old World saves, used to check a parser or derivation change against real data before claiming anything about what saves contain. It is not a fixture set: nothing in the test suites reads this directory, and a fresh clone starts empty. Populate it yourself — and note that a git worktree is its own checkout, so a session working under `.claude/worktrees/` starts with neither this corpus nor the gitignored `/Reference` symlink even when both sit in the primary checkout beside it. (`scripts/lib/paths.ts` resolves the worktree layout for `Reference/XML`; nothing does for the saves.)

It exists because the repo's expensive bugs have been claims about the data that nobody measured — a flag read under an element name the game never writes, a name join that matched every player because single-player saves leave the name empty, a band printed as a point estimate. Each was answered by running the change across a dozen real saves and counting. Keep enough saves here to make that cheap, and pick them for the cases that have actually caught bugs: a single-player save (every player's name is empty), a multiplayer duel, a game with more than two nations, a realm that was eliminated mid-game, a city that changed hands, and a spread of game versions.

## Getting saves

### From the cloud, if you are the operator

`./per-ankh admin saves pull` draws a stratified sample of games out of D1 and writes their original ZIPs here, which is the only way to reach a stored save locally — `./per-ankh backup` is D1 only (`restore` prints `R2 / KV: untouched`), so a snapshot gives metadata rows and no archive. It reads remote R2, so it is gated like every other `./per-ankh admin` command; `--dry-run` prints the allocation without downloading. The draw is a coverage floor over every `game_mode` × `map_size` × `victory_type` cell and every `map_class`, turn band and `parser_version`, then proportional for what is left, because the rare cells are the half of the corpus that has actually caught defects. Each file is named for its shape (`network-smallest-conquest-t72-<game_id>.zip`) and `pull-manifest.json` records what was picked and why, plus the realized build-version and mod spread — the version spread this README asks for can only be reported after the fact, since the build is in the save's Root `Version` attribute and not in any column. The **`admin-cli` skill** has the rest.

### By hand

Copy them out of your **user data** folder, not the game install — `~/.local/share/OldWorld/Saves/` on Linux, `~/Library/Application Support/OldWorld/Saves/` on macOS (`docs/cloud-rewrite-spec.md` records the macOS path; Windows differs again). Completed games are in that folder's `Completed/` subdirectory, which is the only kind worth taking: `validateCompletedGame` rejects a save without `<Game><GameOver/>`, so an in-progress save fails the upload with `NOT_COMPLETED` (a game that ended without a recorded winner is fine — those pre-date v1.0.62443 and import with the winner and victory-type cards both showing `-`). Age is otherwise no obstacle, and old saves are the point: `docs/save-file-format.md` documents per-event-type retention and temporal fidelity measured across a corpus spanning v1.0.62443 to v1.0.83591.

Git ignores everything here except this README, `.gitkeep`, and `sample.xml` (`.gitignore:71-74`), so saves — which carry other players' names and Steam ids — cannot be committed by accident, and nor can `pull-manifest.json`. Nothing reads `sample.xml`; don't give a real save that name.

## Refreshing the corpus and loading it into dev

These steps replace the corpus with a fresh draw from prod and give the drawn games a parsed blob in local dev. Steps 1 and 5 read prod. Step 6 needs `./per-ankh dev` running, because it posts to the local Worker on `:8787` with the `ADMIN_CLI_TOKEN` from `cloud/.dev.vars`.

1. Take a prod snapshot: `./per-ankh backup`. It writes `backups/per-ankh-share-index-remote-<ts>.sql` and a matching `.sqlite`.
2. Load the snapshot into local D1: `./per-ankh restore --local`. It reads the newest `backups/*.sql`, drops every local table and replays the dump. Local rows that are not in the dump are lost. R2 and KV are untouched.
3. Apply the migrations the snapshot predates: `(cd cloud && npm run migrate:local)`. The dump carries prod's `d1_migrations` rows, so this applies only the migrations in this checkout that prod had not run. Without it, the Worker's queries fail on columns the schema does not have yet. `handleMe` is one of them, so login breaks.
4. Clear the corpus: `rm test-data/saves/*.zip test-data/saves/pull-manifest.json`. This keeps `README.md` and `.gitkeep`.
5. Preview the draw with `./per-ankh admin saves pull --dry-run`, then run `./per-ankh admin saves pull`. The default target is prod. Each download is also cached as `$TMPDIR/per-ankh-pull-saves/<game_id>.zip`. Add `--tournaments` to both commands to also pull every game a tournament match links, on top of the draw.
6. Load the cached saves into dev: `./per-ankh admin reparse-all --local --yes --cache-dir "$TMPDIR/per-ankh-pull-saves"`.

Steps 1 to 3 come before the pull because step 6 can only load a game that has a row in local D1. The pull draws its game ids from prod D1, so a snapshot taken just before it gives local D1 the same ids.

Step 6 selects every local game whose `parser_version` differs from this checkout's `PARSER_VERSION` (`src/lib/parser/types.ts`). For each one it reads the save from the cache directory, then from local R2. It parses the save and posts it to `POST /v1/admin/games/:user_id/reparse-upload`. The Worker writes the blob, the ZIP and fresh D1 rows under the game's real owner. A selected game you did not pull is reported as missing, and that is expected. A miss can leave an empty file in the cache directory. `readCachedSave` ignores empty files.

These games stay without a blob in dev after step 6:

- A game already at the current `PARSER_VERSION` in local D1. Step 6 does not select it.
- A second upload of the same match, such as an observer's. The pull keeps one upload per `xml_game_id`.
- A game uploaded to prod after the step 1 snapshot. It has no local row.

The download cache is under `$TMPDIR`, which macOS clears. Run step 6 soon after step 5, or pass the same durable `--cache-dir` to both commands.

### Pulling more games for dev

Run `./per-ankh admin saves pull --sample N --out <dir>` with a `<dir>` outside `test-data/saves/`, then repeat step 6. The separate directory keeps the corpus and its manifest as they are, and the pull writes its own `pull-manifest.json` into `<dir>`. With the same seed and an unchanged prod `games` table, the larger draw starts with the corpus draw, whose saves come from the cache, so only the extra picks are downloaded. A `--sample` at or above the pool size takes every game. Run `./per-ankh admin saves pull --tournaments --out <dir>` the same way to load the tournament games into dev without adding them to the corpus.

## What a save is

A ZIP archive containing a single XML file (`docs/save-file-format.md` is the authority on its contents). Read one without unpacking it:

```bash
unzip -l test-data/saves/OW-Maurya-Year111-*.zip          # list the entry
unzip -p test-data/saves/OW-Maurya-Year111-*.zip '*.xml' > /tmp/save.xml
```

`src/lib/parser/extract-zip.ts` enforces the limits the app will apply to the same file: 50 MB compressed, 100 MB uncompressed, at most 10 entries, and a compression ratio under 100.

## Exercising the parser on one

The app runs the parser in the browser, in a Web Worker (`src/lib/parser/worker.ts`): ZIP extraction, then XML parse, then the orchestrator in `src/lib/parser/parsers/index.ts` that assembles the `FullGameData` blob. Nothing in that chain is browser-bound, though — `extract-zip.ts` takes a plain `ArrayBuffer` and the only dependencies are `fflate` and `fast-xml-parser` — so it also runs headless under `tsx` (a devDependency; every `bake:*` script invokes it the same way), which is what makes "across a dozen saves" a loop rather than a dozen interactive uploads:

```ts
// scratch/parse-corpus.ts — npx tsx scratch/parse-corpus.ts test-data/saves/*.zip
import { readFileSync } from "node:fs";
import { extractXmlFromZip } from "../src/lib/parser/extract-zip.js";
import { parseSaveXml, parseActivePlayerIndex } from "../src/lib/parser/parse-xml.js";
import { extractAllGameData } from "../src/lib/parser/parsers/index.js";
import { validateCompletedGame } from "../src/lib/parser/validation.js";

for (const file of process.argv.slice(2)) {
	const { xml, entryName } = extractXmlFromZip(
		readFileSync(file).buffer as ArrayBuffer,
	);
	const data = extractAllGameData(
		parseSaveXml(xml),
		parseActivePlayerIndex(xml),
		entryName,
	);
	validateCompletedGame(data);
	// … then count whatever the claim is about.
}
```

Going through the running app — `./per-ankh dev`, then the upload flow, with `docs/dev-login.md` for a session without Discord — is the way to exercise the *upload* path end to end (D1 rows, R2 objects, the share blob). Prefer the headless loop when the question is only what the parser makes of a save: it writes nothing into your local D1, which on a machine whose local state is a restored snapshot is also a measurement source.

Reading the XML directly (above) answers a different and often better question: what the *game* wrote, as opposed to what our parser makes of it. `docs/save-file-format.md` says as much — tier and retention questions get answered from a save, not from `src/lib/parser/` and not from this doc.
