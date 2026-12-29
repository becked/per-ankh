# Explore

Explore is the `/stats/explore` page. It has two panels for asking. The "Query" panel is a builder: you choose what to count and how to split it, and the server turns that into one SQL query over the public games. The "Question" panel runs across the page above it and takes a question in plain English, and an AI model turns it into a builder query.

## Query builder

### What the user sees

- **Source:** what you're asking about. There are 12, in 6 groups:
  - Games and players: Games, Players.
  - Leaders and families: Family cities, Leaders.
  - Techs and laws: Laws adopted, Techs researched.
  - Turn by turn: Per-turn series.
  - Units: Mercenary events, Units at game end, Units produced. "Units at game end" counts the units a player still had when the save was written, however they got them. "Units produced" counts the units their cities trained, including ones that later died.
  - Wonders: Wonders available, Wonders built.
- **Measure:** the number to compute, such as Matches, Matches won, Average final points or Earliest turn researched.
  - "Share of matches (%)" and "Share of matches played (%)" are the percentage of matches that meet a condition. Choosing one opens an "In which" box for the conditions, with the same rows as the filters. A condition chooses what counts toward the percentage. A filter chooses which matches are counted at all. At least one condition is needed.
- **Groupings:** up to 3 ways to split the rows, such as Nation, Map size or Player. Grouping by Game gives a list of games, with one row per match.
- **Filters:** up to 8 rows, each with up to 20 values. The operators are "is", "is not", "at least" and "at most". "Laws adopted", "Techs researched" and "Wonders built" also have "includes all of".
  - "Laws adopted", "Techs researched" and "Wonders built" filter players by what they did in the game. "Is" keeps a player who has any of the values, "is not" keeps one who has none of them, and "includes all of" keeps one who has every value. One player must have them all: two players of one game with one law each don't match.
  - When the app has a list of values, you search a picker. Nations, techs, laws, wonders, players and tournaments are some of these lists. A value with art shows its icon, such as a nation's crest or a player's avatar. Otherwise you type the value.
  - "Families" filters players by the classes of all their families. On the Family cities source, "Family class" filters the rows to one class instead.
  - The date filter is a dropdown: All time, Last 12 months or Last 6 months.
- **Sort and rows:** Highest first, Lowest first, or By name (only offered when there's a grouping). Row counts are 10, 25, 50, 100 or 200, with 50 as the default.
- **Share of total:** a button that adds each row's percentage of the rows' total. It appears when there is a grouping and the measure is a count or a sum, because averages, records and percentages don't add up.
- A new query starts with two filters already set: Human is Yes, and Played in the last 6 months. You can remove either one.
- Switching source drops any grouping or filter the new source can't use.
- Nothing runs until you press Ask. Ask stays disabled until something has changed and every filter row is filled in.
- Reset clears the URL and returns to the starting form.

### The URL is the query

- Ask writes the query into the URL, for example `?source=player_summaries&dim=nation&measure=wins&f=is_human:in:1`.
- The URL is always written the same way: fixed parameter order, sorted filters and values, defaults left out. So one question always has one URL.
- Because of that, a link shares the exact question, the back button steps through earlier questions, and the edge cache can reuse answers.
- When the URL holds a query, the page reads it and calls `GET /v1/query`. With no query in the URL, nothing runs.

### What the server does

- `GET /v1/query/catalog` returns the list of sources, groupings, measures and filters, plus the player and tournament lists. It doesn't require sign-in and is cached at the edge for 5 minutes.
- `GET /v1/query` requires sign-in.
- It checks the URL strictly. An unknown name, a repeated filter, or two values on an "at least" filter gets a 400 that names the problem. The page shows that message, and the builder keeps working.
- A row count over 200 is lowered to 200 instead of being refused.
- It builds one SQL statement. All the SQL text comes from the server's own list of allowed names. A `game_mode` value picks one of three subqueries from that list. Every other value from the user is passed as a bound `?`, so user input never becomes SQL.
- Every query is a grouped total with a row limit. It can't return raw rows. For "Shortest game" and "Longest game", each row also carries the id of the one game that holds its record.
- Grouping by Game reads only one upload per match, whatever the measure. Rows with the same number are ordered by save date, newest first.
- Only public games are included, and challenge runs are left out.
- A match uploaded by both players is counted once. Averages, sums and "Shortest game" read only one upload per match.
- Grouping by Player leaves out seats that don't belong to any account.
- "Is not" also leaves out rows where the value is missing. On "Techs researched" and "Wonders built" it keeps a player with nothing recorded. On "Laws adopted" it does too, unless the save records no laws for any player. That leaves out saves from before the game recorded laws, and also games where nobody adopted one.
- Answers are cached at the edge for 60 seconds.

### Results

- Each group gets one row, and the measure comes after the groupings.
- A percentage measure, such as "Win rate (%)", has the number of matches it is taken from in the next column.
- "Share of total" adds a "Share of rows' total (%)" column. The total covers every row, also the rows the row count leaves out. When one player or match is in several rows, the total counts it once in each. For example, "Matches played" grouped by "Law" counts a player who adopted two laws twice, so 100% is the number of player and law pairs.
- Values show their game names and icons. Player names link to the player's profile and show their avatar.
- For "Shortest game" and "Longest game", the number links to the game that holds the record for that row. When several games tie, it links to the one with the latest save date.
- A game links to its page. It shows the name its owner or the save gave it. A game nobody named shows its nation and number of turns, such as "Hatti - 131 turns". The save date is beside the name.
- In a list of games, the "Matches played" measure is called "Players": the number of players in that game that match the filters, AI players included unless a filter leaves them out. "Matches won" is called "Winners" there, and counts the ones who won.
- When a list of games has more rows than the row count allows, a line under the table says that the list was cut off.
- A value the save doesn't record appears as "Not recorded". That row is kept, not dropped.

### Limits

- Each IP address gets 300 requests per hour, shared between the catalog and queries. The setting is `AD_HOC_QUERY_PER_HOUR`.
- Only fields in the server's list can be queried. `online_id`, `discord_id` and `email` aren't in the list.

## Asking in plain language

### What the user sees

- The "Question" panel sits above the "Query" builder.
- You type a question and press Ask.
- The page fills the builder with the query the AI produced and shows the results. You can check that query and edit it.
- If you open another query while a question is pending, the page stays on that query and drops the answer. The question still counts against the limits.
- If the question can't be answered, one line appears under the box that says why. Up to three related queries that Explore can answer can appear under it as links. The builder still works.
- A page opened from a link shows that query written out as a sentence in the box. If you type over it, your text stays.
- You must be signed in. If your session has expired, you go to sign-in and come back to the same page.
- Members of the Old World Discord server can also ask with the bot's `/per-ankh ask` command. The bot answers in the channel with a chart, the selection in words and a link to the query in Explore. The asker needs a Per-Ankh account. The reply to a question it can't answer lists the related queries as links to Explore, each with a "Show" button. Any member with a Per-Ankh account can press it, and the bot posts that query's answer in the channel as a new message.

### What the server does (`POST /v1/query/ask`)

- It sends the question to DeepSeek V4.1 Flash on Cloudflare Workers AI. Temperature is 0 and reasoning effort is "none".
- The model answers by calling one tool, which returns an Explore selection.
- The server checks that answer:
  - The selection must parse like a hand-built URL.
  - Every enum value must be on the same lists the builder's pickers use.
  - Player and tournament names are matched in code, not by the model. An exact name match wins. Otherwise the typed name must be part of exactly one roster name.
- A question that asks for a list of games counts human players only, unless it asks about AI players or its measure is a count of games. The filter shows in the builder as "Human".
- If a check fails, the model gets one retry with the error message. A second failure returns a 422.
- If the model says Explore can't answer the question, the user sees that reason and the related queries the model suggested. Each suggestion gets the same checks as an answer. One that fails is dropped, with no retry.
- The browser then goes to the query URL, and the normal `GET /v1/query` answers it.
- A `/per-ankh ask` question goes through the same steps, and the Worker then runs the query itself. [`POST /v1/discord/interactions`](api-reference.md#post-v1discordinteractions) describes the route.

### Cache

- The same question on the same UTC day is answered from KV with no model call. Case and spacing are ignored.
- The site and the bot share the cache.
- A cached answer doesn't count against the limits below, except the bot's hourly limit.
- A refusal is cached with its suggestions when the model refused on its first reply.
- A refusal is not cached if reading the player or tournament list failed while its suggestions were checked.
- Failures are not cached, because a name that matched nobody might match later that day.

### Limits

These are checked in this order, before any model call. A question asked through the bot counts against the same limits as one asked on the site, except where noted.

- 30 `/per-ankh ask` commands and "Show" presses per account per hour. This one applies to the bot only and counts cached answers too. It is the only limit on "Show", which makes no model call.
- 30 questions per account per 24 hours, answered or refused.
- 60 per IP address per hour. This one applies to the site only.
- 300 in total per hour.
- A $10 budget per calendar month, shared with the screenshot and article classifiers and the momentum summary: their spend counts against it, and when it is spent asking pauses, on the site and in the bot, until the month turns. Each question is first charged at its worst-case cost, then corrected to the real token count once it finishes.
- A 50-cent budget per UTC day, for questions only. When it is spent asking pauses, on the site and in the bot, until the next UTC day, and the classifiers and the momentum summary keep working.
- Every question that reaches the model is logged in the `ai_usage` table. Rows older than 35 days are deleted by the nightly cleanup.

### Admin controls

- `./per-ankh admin ask off|on` turns the feature off or on, on the site and in the bot. When it's off, cached answers are refused too. The "Show" buttons on earlier bot replies still work.
- `./per-ankh admin ask status` shows whether it's on, this month's Workers AI spend and call count by feature, today's spend for Explore ask, the classifier and the momentum summary, and this month's and today's question counts by source (the site or the bot).
- `./per-ankh admin cache clear ask` clears the cached answers.

### Other notes

- The question text goes into the access log, so a player's name can end up there.
- A refused question also logs its reason and the suggestions it returned: on the access line for the site, and on the `discord_ask_refused` event line for the bot. The bot logs a suggestion opened with "Show" as `ask_suggestion_shown` on the click's access line. To see which link was chosen, compare them with the `GET /v1/query` request URLs the same account asks for next. Cloudflare's own log fields keep the query string, and the access line does not. An answer served from the edge cache leaves no line.
- `npm run eval:ask` runs the test questions against the live model and reports the pass rate, cost and latency.
