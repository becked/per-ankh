// The profile's tabs and what each is called, in the order its tab bar shows
// them. profile-load accepts a ?tab= only if it is one of these, and
// profileHref and ProfileLink write only these. ProfilePage labels its triggers
// from here, and ProfileSkeleton draws the same bar while a profile is loading.
export const PROFILE_TAB_LABELS = {
	overview: "Overview",
	games: "Games",
	tournaments: "Tournaments",
	videos: "Videos",
	screenshots: "Screenshots",
	articles: "Articles",
	stats: "Stats",
	achievements: "Achievements",
	suggested: "Suggested",
} as const;

export type ProfileTab = keyof typeof PROFILE_TAB_LABELS;

export const PROFILE_TABS = Object.keys(PROFILE_TAB_LABELS) as ProfileTab[];

export function isProfileTab(value: string): value is ProfileTab {
	return (PROFILE_TABS as string[]).includes(value);
}
