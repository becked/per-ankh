// Start a new draft and open it in the editor: what "New guide" does, on the
// owner's Guides tab and on the home panel alike. Resolves to the message to
// show when no draft was made, or null once it has navigated away. A
// signed-out caller is sent to sign in and back to `from`.

import { goto } from "$app/navigation";
import { resolve } from "$app/paths";
import { ApiError, cloudApi, UnauthorizedError } from "$lib/api-cloud";
import { loginBounce } from "$lib/utils/safe-next";

export async function startGuide(from: URL): Promise<string | null> {
	try {
		const { guide } = await cloudApi.createGuide("");
		await goto(resolve("/guides/edit/[id]", { id: guide.guide_id }));
		return null;
	} catch (err) {
		if (err instanceof UnauthorizedError) {
			// eslint-disable-next-line svelte/no-navigation-without-resolve -- dynamic next-query construction; resolve()'s branded types don't admit dynamic search strings
			await goto(loginBounce(from));
			return null;
		}
		return err instanceof ApiError ? err.message : "Couldn't start a guide";
	}
}
