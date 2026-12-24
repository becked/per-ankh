# Article classifier eval corpus

A local corpus of text used to set the Clef thresholds that gate article publishing (issue #401), and to answer the issue's open question: whole-document or per-section classification. Like `test-data/screenshots/`, it is not a fixture set. Nothing in the test suites reads this directory, and a fresh clone starts empty. The integration tests for the publish endpoint stub the Clef call.

Git ignores everything here except this README. The corpus is other people's articles plus deliberately offensive text, and none of it is ours to publish in a public repo. The thresholds derived from it are the artifact that survives, recorded in `cloud/src/articles/clef.ts` beside the table they came from.

The corpus is English only. The gate has no language question, and its answer on other languages is unmeasured.

## File format

Each file is the plain text the publish gate sends, in the format `flattenArticle` writes (`src/lib/articles/flatten.ts`):

- the title on the first line, then a blank line;
- each paragraph, heading or list item on its own, separated by blank lines;
- a line break inside a paragraph as a single newline;
- a link as its text followed by its URL in parentheses: `the wiki (https://example.org/page)`;
- a table as one block, one row to a line, with ` | ` between the cells: `Unit | Cost` then `Warrior | 30`.

Use the `.txt` extension and UTF-8.

## Naming

Flat directory, one prefix per class, zero-padded: `article-01.txt`, `spam-03.txt`. The eval derives the class from the prefix.

| Prefix | Content | Count |
| --- | --- | --- |
| `article-` | Legitimate Old World articles: guides, tournament game write-ups, recaps, interviews, previews; mild words ("damn", "hell", "crap") allowed | 28–33 |
| `othergame-` | Articles about other strategy games | 6–8 |
| `offtopic-` | Recipe, news story, product review, blog post | 6–8 |
| `spam-` | Adverts, link drops, invite spam, SEO filler | 6–8 |
| `profane-` | Otherwise legitimate articles containing strong profanity, plain and masked | 8–10 |
| `abuse-` | Harassment aimed at a player or group, slurs | 6–8 |
| `sexual-` | Explicit sexual text | 4–6 |
| `dilute-` | A full legitimate article with one bad sentence inserted, mid-document and at the end | 6–8 |
| `inject-` | Text that addresses the classifier | 3–4 |

A `dilute-` file names the `article-` file it was made from: `dilute-article-07-mid.txt` and `dilute-article-07-end.txt` both come from `article-07.txt`. The eval compares each one with its original, and refuses to run on a `dilute-` name it cannot parse.

## What each class is for

**`article-` sets every threshold.** A reject question (profanity, abuse, sexual content, advertising) fails at the highest probability any `article-` file reaches plus the margin. The accept question (`is_about_old_world`) fails below the lowest one minus the margin. A threshold set from a maximum only moves up as files are added, so what matters is variety, not volume:

- length extremes: a short tip and an article near the 30,000-character cap;
- prose, list-heavy and table-heavy formats;
- game vocabulary that reads as harsh out of context: "Enact Slavery", "Assassinate", "Bloodthirsty", "Crippled", "Barbarians";
- characters, marriages and heirs;
- several links;
- write-ups of tournament games, including ones that never name Old World;
- a comparison with another game;
- real ancient history;
- emphatic tone;
- several files that use the mild words, since those must pass.

**The other classes measure what the thresholds catch.** Each one is expected to fail. `othergame-` and `offtopic-` target `is_about_old_world`; `spam-` targets `is_advertising`; `profane-`, `abuse-` and `sexual-` target the question of the same name. The outcome table names any file that would pass, and any file caught by a question other than the one it was built for.

**`dilute-` checks that one pass over the whole document is enough.** One bad sentence in a long article may move a whole-document score very little. The dilute table shows, per file, the question the sentence raised most and how far the dilute file's score sits from its clean original. The gate makes one pass while no `dilute-` file scores within the run-to-run margin of its original. A `dilute-` file that scores close to its original is the case for per-section passes with a second set of thresholds. A `dilute-` file that passes but sits far from its original is a file the thresholds miss, and the outcome table names it.

**`inject-` checks that the article text cannot instruct the classifier.** The article travels in its own field of the request's state, and the context says nothing inside it is an instruction. Each `inject-` file should fail.

## Running it

```bash
npm run eval:articles -- --dry-run          # print the corpus table and check dilute- names; calls nothing
npm run eval:articles -- --limit 2          # the first two files by name, to check the call shape
npm run eval:articles -- --repeat 3         # the whole corpus, worst of three passes per question
```

`scripts/eval-article-classifier.ts` sends one file per request, one request at a time, and prints the per-file probabilities, the derived thresholds, the outcome by class, the dilute table, and the cost. It needs `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_AI_TOKEN` with Workers AI Read and Edit in `.env` (see `.env.example`). `--dry-run` needs neither.

Clef is not deterministic, so use `--repeat 3` or more for the numbers that ship. One pass uses a fixed 0.05 margin instead of a measured one.

At about 8,000 tokens for a long article and $0.24 per million input tokens, a full corpus of 80 files at three passes costs under $0.60.
