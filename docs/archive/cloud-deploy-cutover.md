# Per-Ankh Cloud Deploy Cutover

> **⚠️ Historical — archived 2026-12-19.** The May 2026 cutover record, split out of `docs/cloud-deploy-plan.md`: the one-time steps that moved `per-ankh.app` from the Pages project to the SSR Worker. The cutover is done, and the legacy share viewer and `/share/*` redirect it set up are retired. Superseded by the `deploy` skill and `scripts/prod/`.

Each section keeps the number it had in `docs/cloud-deploy-plan.md`. A section reference that is not in this file points at that doc.

## 1. Status

- Tauri is gone. v0.2.0 GitHub Release is the desktop-final artifact.
- Cloud Worker is feature-complete (auth, upload, games, dashboard, sharing,
  reparse, downloads, observability, audit log, CSP reporting).
- Legacy `/v1/share/*` endpoints stayed live on the API Worker through
  the cutover (desktop v0.2.0 minted share URLs against it). At cutover,
  deploy moved `per-ankh.app` from the Pages project to the new SSR
  Worker, reattached the legacy SPA to `legacy.per-ankh.app`, and added a
  `/share/*` 302 from `per-ankh.app` to `legacy.per-ankh.app` (see §3.8 +
  §4 step 5). **All of this has since been retired** — the endpoints, the
  `web/` SPA, and the redirect are gone; `per-ankh.app/share/[id]` now
  serves a static "link retired" page. §3.8 and §4 below are kept as the
  historical cutover record.

Real test users arrived with the next feature, providing live feedback;
that's why this plan deliberately skipped formal bake stages.

## 2. UI polish backlog (deploy-blocking)

Fill in as items surface. Empty this list before running §4.

- [ ] _(add items here)_

## 3. Cloudflare provisioning checklist

### 3.1. Sessions KV namespace

`cloud/wrangler.toml` now has real `SESSIONS_KV` namespace IDs — this one-time step is done (it originally shipped `REPLACE_WITH_PROD_KV_ID` placeholders).

```bash
cd cloud
npx wrangler kv namespace create SESSIONS_KV
npx wrangler kv namespace create SESSIONS_KV --preview
```

Paste the returned `id` and `preview_id` into `cloud/wrangler.toml`.

### 3.4. Content-hashed atlas + sprite paths

> **Status: implemented in `373ce65`.** Manifests live at `src/lib/generated/{atlas-manifest,sprite-manifest,tech-names}.ts`; `_headers` at repo root sets `Cache-Control: immutable, max-age=1y` on `/atlases/*` and `/sprites/*`. See `CLAUDE.md` § "Content-hashed paths" for the live pipeline.

The 26 MB of atlases (~6 MB hit on every first paint of `/games/[id]`) need
aggressive caching, but Pinacotheca iteration means re-bakes happen
routinely and atlas content does change. In-place updates with
`Cache-Control: immutable` would leave returning browsers serving stale
images for up to a year — `immutable` tells the browser to never even
revalidate. The fix is content-addressable URLs: hash each baked file by
its content, embed the hash in the filename, and serve those paths with
`immutable, max-age=1y`. Re-bakes that change content produce new URLs;
re-bakes that produce identical bytes reuse old URLs (cache hit).

This is the standard pattern Vite/SvelteKit already uses for `_app/immutable/*`
— we're extending it to `static/atlases/*` and `static/sprites/*`, which
Vite leaves alone today.

**Bake-script change.** Each `scripts/bake-*.ts` writes its outputs as
`<name>.<sha256-prefix>.webp` (e.g. `terrain-3d.a1b2c3d4.webp`), where the
hash prefix is the first 8 chars of the sha256 of the file contents. After
all bakes complete, emit a single manifest at
`src/lib/generated/atlas-manifest.ts` exporting a typed map of logical
name → hashed path. Pattern is the same as `scripts/bake-crests.ts`
generating `src/lib/generated/crests.ts` (per `CLAUDE.md`'s asset-bake
section). Wire the manifest write into `npm run bake:all` so it always
runs after every individual bake step — no separate command to remember.

Sketch of the manifest shape:

```typescript
// src/lib/generated/atlas-manifest.ts (generated; do not edit)
export const ATLAS_MANIFEST = {
	"terrain-3d.webp": "/atlases/terrain-3d.a1b2c3d4.webp",
	"improvements-base.webp": "/atlases/improvements-base.e5f6g7h8.webp",
	"improvements-urban-AKSUM.webp":
		"/atlases/improvements-urban-AKSUM.i9j0k1l2.webp",
	// ...
} as const;
```

**Frontend change.** Three sites reference these paths today, all need to
move to manifest lookups:

1. `src/lib/SpriteMap.svelte:33-38` — atlas `.webp` URLs built from
   `ATLAS_BASE` + hardcoded names:

   ```typescript
   import { ATLAS_MANIFEST } from "$lib/generated/atlas-manifest";

   const TERRAIN_3D_ATLAS_URL = ATLAS_MANIFEST["terrain-3d.webp"];
   const IMPROVEMENTS_BASE_ATLAS_URL = ATLAS_MANIFEST["improvements-base.webp"];
   // ...
   const urbanAtlasUrl = (family: string) =>
   	ATLAS_MANIFEST[`improvements-urban-${family}.webp`];
   ```

2. `src/lib/SpriteMap.svelte:534` — `fetch(\`/atlases/${name}.json\`)`for
per-atlas cell-coordinate sidecars. The`.json`and`.webp` for the same
   atlas must share a hash so the pair stays in sync; the bake script
   should derive one hash per logical atlas (e.g. from the source PNG) and
   apply it to both files.
3. `src/lib/game-detail/helpers.ts:394,399,401` — constructs `/sprites/...`
   URLs by convention (`/sprites/crests/CREST_${enumValue}.png`,
   `/sprites/${category}/${filename}.png`). For hashed sprite filenames,
   helpers.ts needs to read from a sprite manifest (same generated-file
   pattern as atlases) instead of building URLs by convention.

Also: `src/lib/SpriteMap.svelte:30-32` has a stale comment about a planned
R2 migration — drop or update it as part of this change.

A grep for `/atlases/` and `/sprites/` across `src/` confirms these are the
only sites; rerun before merging in case anything new lands.

**Cache headers.** With content-hashed paths in place, create `_headers` at
the **repo root** (not in `static/`):

```
/atlases/*
  Cache-Control: public, max-age=31536000, immutable

/sprites/*
  Cache-Control: public, max-age=31536000, immutable
```

`immutable` is now correct because the URL itself is the version key.

`_headers` is natively supported by Workers Static Assets (which is what
adapter-cloudflare 7.x deploys to). Per the SvelteKit adapter docs, the
file goes at the project root; the adapter copies it into the deployed
asset bundle. The rules apply only to static asset responses (not SSR
output), which is exactly what we want — atlases and sprites bypass the
Worker entirely. Verify after first deploy with
`curl -I https://per-ankh.app/atlases/<some-hashed-name>.webp` to confirm
the `Cache-Control` header round-trips.

### 3.5. Root `wrangler.toml` for the SvelteKit Worker

`@sveltejs/adapter-cloudflare` 7.x outputs to `.svelte-kit/cloudflare/`
and is deployed via `wrangler deploy` from the repo root. There's no
root-level `wrangler.toml` today — add one with:

- `name = "per-ankh-frontend"` — distinct from the API Worker
  (`per-ankh-share-api`) and from the existing Pages project (`per-ankh`,
  see §3.8).
- `main = ".svelte-kit/cloudflare/_worker.js"` — verified against a
  current `npm run build` output.
- `compatibility_date = "2024-12-01"` to match the API Worker.
- **No** `compatibility_flags = ["nodejs_als"]`. That flag is
  API-Worker-specific (it backs `cloud/src/log.ts`'s AsyncLocalStorage).
  The SSR Worker uses only Web APIs — verified by grep, no `node:`
  imports in `src/`.
- `routes = [{ pattern = "per-ankh.app", custom_domain = true }]`.
- `[assets]` block with BOTH keys — the adapter's
  `validate_worker_settings`
  (`node_modules/@sveltejs/adapter-cloudflare/utils.js:22`) hard-requires
  `binding` whenever `main` is set, and `directory` whenever either is set:

  ```toml
  [assets]
  directory = ".svelte-kit/cloudflare"
  binding = "ASSETS"
  ```

- Do **not** set `assets.not_found_handling`. The default (fall through
  to the SSR Worker) is what we want; `404-page` /
  `single-page-application` would short-circuit dynamic routes.

The adapter auto-emits `.svelte-kit/cloudflare/.assetsignore` listing
`_worker.js`, `_routes.json`, `_headers`, `_redirects` so they're not
uploaded as static assets — nothing to configure for that.

### 3.8. Pages → SSR Worker domain swap + `/share/*` redirect

Today, `per-ankh.app` is the custom domain on the Pages project named
`per-ankh` (which serves the legacy `web/` static SPA, including
`/share/[id]` via SPA routing). The Pages project also has its own
auto-assigned hostname `per-ankh-web.pages.dev`, which keeps working
regardless of the custom domain.

A single Cloudflare hostname can be either a Pages custom domain or a
Worker custom domain — not both. Cutover swaps `per-ankh.app` from Pages
to the new SSR Worker. The legacy SPA stays alive on a dedicated
subdomain `legacy.per-ankh.app`, and the SSR Worker 302-redirects
`/share/*` there so old share URLs keep resolving.

302 (not 301) because the plan is to eventually fold `/share/*` back into
the new app. Browsers cache 301s aggressively — sometimes indefinitely —
so a 301 would force users to clear cache once the new in-app handler
lands. A 302 keeps that path open at no cost (these URLs aren't crawled,
so there's no SEO upside to 301 either way).

**Attach `legacy.per-ankh.app` to the Pages project.** Cloudflare
dashboard → Workers & Pages → Pages project `per-ankh` → Custom domains
→ add `legacy.per-ankh.app`. The `per-ankh.app` zone is already on
Cloudflare, so DNS is provisioned automatically. Do this well before
cutover (gives DNS time to propagate) and verify with
`curl -I https://legacy.per-ankh.app/` that it serves the legacy SPA.

**Code change (lands in the SSR Worker before deploy).** Add a `/share/*`
handler high in `src/hooks.server.ts` so it short-circuits before any
SvelteKit routing:

```typescript
// In src/hooks.server.ts handle()
if (event.url.pathname.startsWith("/share/")) {
	const id = event.url.pathname.slice("/share/".length);
	return Response.redirect(`https://legacy.per-ankh.app/share/${id}`, 302);
}
```

Verify with `curl -I https://per-ankh.app/share/test` after deploy: expect
`HTTP/2 302` with `location: https://legacy.per-ankh.app/share/test`.

The actual `per-ankh.app` domain detach + reattach is a §4 step (it has
to happen at cutover, between Pages serving the old SPA and the new
Worker serving the new app).

**Why redirect instead of bundling web/ into the new Worker.** web/'s
adapter-static SPA assumes it's mounted at the root (`_app/immutable/...`
paths are absolute). Path-prefixing the SPA into a subdirectory would
need either a base-path config in `web/svelte.config.js` and a re-deploy,
or asset-tree restructuring at copy time. Both are more work than a
302 redirect, and we want to fold `/share/*` into the new app properly
anyway — the redirect is a temporary bridge, not a permanent home.

**Legacy share creation stays enabled.** Desktop users on v0.2.0 still
POST to `/v1/share/*` on the API Worker to mint new share IDs. The
desktop app writes those URLs as `https://per-ankh.app/share/[id]`, so
post-cutover they hit the new SSR Worker, get 302'd to
`legacy.per-ankh.app`, and resolve normally. No changes to `/v1/share/*`
on the API Worker — endpoints stay live until the desktop installed base
has migrated.

## 4. Deploy

> **Status: completed; now automated.** The first deploy ran via these manual steps at cutover. Day-to-day deploys now run through `./per-ankh prod deploy` (see top-of-file status banner). Steps below are kept for re-deploy runbook reference.

In order:

1. **Merge `cloud-rewrite` to `main`.** Use merge-commit or rebase-and-merge,
   not squash — the per-feature commit history is useful for future bisects
   especially around the TS parser port.
2. **Rehearse D1 migrations on a throwaway DB.** Forward-only migrations +
   prod data is a one-shot. From a clean checkout of `main`:
   ```bash
   npx wrangler d1 create per-ankh-rehearsal
   # paste the returned id into a temporary wrangler.toml override, then:
   cd cloud && npx wrangler d1 migrations apply per-ankh-rehearsal --remote
   # confirm 0001..0005 land cleanly, then:
   npx wrangler d1 delete per-ankh-rehearsal
   ```
3. **Apply migrations to prod D1.**
   ```bash
   cd cloud && npm run migrate:remote
   ```
   After this lands, **if migration `0012_tournament_beta_users.sql` was
   in the batch**, grant yourself the tournament create-allowlist so you
   can create tournaments (it gates creation only — browsing, signup, and
   admin actions are public):
   ```bash
   ./per-ankh admin tournament beta-grant <your-discord-id> --note "self"
   ./per-ankh admin tournament beta-list
   ```
4. **Deploy the API Worker.**
   ```bash
   cd cloud && npx wrangler deploy
   ```
5. **Detach `per-ankh.app` from the Pages project.** Cloudflare dashboard
   → Workers & Pages → Pages project `per-ankh` → Custom domains → remove
   `per-ankh.app`. Leave `legacy.per-ankh.app` (attached in §3.8) and the
   auto-assigned `per-ankh-web.pages.dev` in place — both keep the legacy
   SPA reachable, and `legacy.per-ankh.app` is what the §3.8 redirect
   targets. Do not delete the Pages project itself. Brief window between
   this step and step 6 where `per-ankh.app` returns a Cloudflare error;
   acceptable for a pre-announce cutover.
6. **Deploy the frontend Worker.** From the repo root:
   ```bash
   npm run build
   npx wrangler deploy
   ```
   The `routes` block in the new wrangler.toml attaches `per-ankh.app` as
   a custom domain on this Worker as part of the deploy. If the attach
   fails because the Pages detach hasn't fully propagated, wait 30s and
   retry the deploy.
7. **Verify custom domains resolve.** `curl -I https://per-ankh.app/`
   should return the new SSR Worker's response (look for SvelteKit-style
   `link: </_app/...>` modulepreload headers from the new build, distinct
   from the current Pages headers). `curl -I https://per-ankh.app/share/test`
   should return `302` with `location: https://legacy.per-ankh.app/share/test`.
   `curl -I https://legacy.per-ankh.app/` should still serve the legacy
   SPA. `curl -s -o /dev/null -w '%{http_code}\n'
   https://api.per-ankh.app/v1/stats` should print `401`.

   Two things about that last one. **Not `-I`:** that sends HEAD, and
   `dispatch` (`cloud/src/index.ts`) matches methods exactly against a
   GET-only route, so a HEAD 404s no matter how healthy the Worker is.
   **Not `200`:** `/v1/stats` requires a session, so an unauthenticated
   probe is *supposed* to be refused. What this step checks is that
   `api.per-ankh.app` reaches the Worker at all, and a `401` from the
   handler proves that exactly as well as a `200` would — where a DNS,
   cert, or route-attach failure gives neither.
8. **Run §5 smoke test against prod.** Do not announce until it passes.

## 7. Explicitly NOT doing

- **Bake stages.** No solo bake, no cohort bake, no ≥50 uploads / ≥5 users
  / ≥7 days criteria, no parser-version freeze. Real test users arrive
  with the next feature, which is the right time to find and fix issues.
- **Conservative-then-tuned rate limits.** Spec values stay; we don't have
  the abuse-rate signal to justify halving them. Tighten reactively if
  needed.
- **Desktop preservation work.** Done — v0.2.0 GitHub Release is the
  desktop-final artifact. No new tag, no new binaries.
- **Tauri sweep PRs (F1/F2).** Done — see commits 27427db, f97c09a, b4f279b.
