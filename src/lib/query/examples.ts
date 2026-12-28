// The questions /stats/explore shows before anything has been asked. Each is a
// link to a stored selection, so choosing one makes no model call. A test
// parses every selection with the Worker's own parser
// (cloud/src/query/examples.test.ts), so a catalog change can't break one.

export interface ExampleQuestion {
	question: string;
	// The canonical query string.
	selection: string;
}

export const EXAMPLE_QUESTIONS: readonly ExampleQuestion[] = [
	{
		question: "Which nation has the best win rate?",
		selection:
			"source=player_summaries&dim=nation&measure=win_rate&f=is_human:in:1",
	},
	{
		question: "Who has won the most matches?",
		selection: "source=player_summaries&dim=player&measure=wins",
	},
	{
		question: "What's the earliest turn anyone has adopted Monotheism?",
		selection:
			"source=law_events&measure=earliest_law_turn&f=law:in:LAW_MONOTHEISM",
	},
	{
		question: "When does each nation research Steel, on average?",
		selection:
			"source=tech_events&dim=nation&measure=avg_tech_turn&f=is_human:in:1&f=tech:in:TECH_STEEL&sort=measure_asc",
	},
	{
		question: "Which wonders get built most often?",
		selection: "source=wonder_events&dim=wonder&measure=wonders_built",
	},
	{
		question: "Who has trained the most Ballistas?",
		selection:
			"source=player_units_produced&dim=player&measure=units_produced&f=unit:in:UNIT_BALLISTA",
	},
];
