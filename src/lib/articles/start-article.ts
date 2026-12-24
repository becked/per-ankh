// Start a new draft and open it in the editor: what "New article" does on the
// owner's Articles tab. Resolves to the message to show when no draft was made,
// or null once it has navigated away or asked a caller whose session expired
// to sign in again. Sign-in returns to the same URL.

import { goto } from "$app/navigation";
import { resolve } from "$app/paths";
import { ApiError, cloudApi, UnauthorizedError } from "$lib/api-cloud";
import { signInDialog } from "$lib/auth/sign-in";

export async function startArticle(): Promise<string | null> {
	try {
		const { article } = await cloudApi.createArticle("");
		await goto(resolve("/articles/edit/[id]", { id: article.article_id }));
		return null;
	} catch (err) {
		if (err instanceof UnauthorizedError) {
			signInDialog({ reason: "Sign in to start an article.", signedOut: true });
			return null;
		}
		return err instanceof ApiError ? err.message : "Couldn't start an article";
	}
}
