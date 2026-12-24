// Why a viewer reported an article (issue #401). The Worker's valibot schema
// validates against this list, the report dialog renders its labels, and the
// admin queue renders the same labels.
//
// The ids mirror the text gate's questions (cloud/src/articles/clef.ts) where a
// question exists, because a report is a claim that the gate got that
// question wrong on this article. `personal_information` is a harm the gate has
// no question for, and `other` is for a viewer who cannot name what is wrong.
// Neither is free text, for the reason the screenshot reasons give
// (src/lib/screenshots/report-reasons.ts).
export const ARTICLE_REPORT_REASONS = [
	"not_old_world",
	"profanity",
	"abuse",
	"sexual_content",
	"advertising",
	"personal_information",
	"other",
] as const;

export type ArticleReportReason = (typeof ARTICLE_REPORT_REASONS)[number];

export const ARTICLE_REPORT_REASON_LABELS: Record<ArticleReportReason, string> =
	{
		not_old_world: "Not about Old World",
		profanity: "Strong profanity",
		abuse: "Abuse or harassment",
		sexual_content: "Sexual content",
		advertising: "Advertising or spam",
		personal_information: "Someone's personal information",
		other: "Something else",
	};

export function articleReportReasonLabel(reason: string): string {
	// An unknown reason is shown rather than dropped, for the screenshot
	// list's reason: a Worker ahead of the browser across a deploy.
	return ARTICLE_REPORT_REASON_LABELS[reason as ArticleReportReason] ?? reason;
}
