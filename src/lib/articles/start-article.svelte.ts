// What a "New article" button does: start a draft and open it in the editor.
// `creating` disables the button while the draft is made, because each call
// creates one. A failure toasts. A caller whose session expired is asked to
// sign in again, which returns to the same URL.

import { goto } from "$app/navigation";
import { resolve } from "$app/paths";
import { ApiError, cloudApi, UnauthorizedError } from "$lib/api-cloud";
import { signInDialog } from "$lib/auth/sign-in";
import { toast } from "$lib/ui/toast";

export class ArticleStarter {
	creating = $state(false);

	// An arrow, so a button can take it as its onclick.
	start = async (): Promise<void> => {
		if (this.creating) return;
		this.creating = true;
		try {
			const { article } = await cloudApi.createArticle("");
			await goto(resolve("/articles/edit/[id]", { id: article.article_id }));
		} catch (err) {
			if (err instanceof UnauthorizedError) {
				signInDialog({
					reason: "Sign in to start an article.",
					signedOut: true,
				});
				return;
			}
			toast.error(
				err instanceof ApiError ? err.message : "Couldn't start an article",
			);
		} finally {
			this.creating = false;
		}
	};
}
