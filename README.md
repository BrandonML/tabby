# Tabby

**[Get Tabby on the Chrome Web Store](https://chromewebstore.google.com/detail/tabby-new-tab-for-adoptab/elfpnkoboidkgahmoggodpnmekfodcig)** · **[Get Tabby on Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/fieeoalehgckgnkohkdblljmgaemaiho)**

Tabby is a Manifest V3 extension (Chrome and Edge) that replaces the new tab page with a nearby, photo-ready adoptable cat. It uses a cache-first UI and a small backend proxy so the RescueGroups public API key never ships in the extension.

## How Tabby works

- New-tab UI with instant cached-card rendering and stale-while-revalidate refresh: the last-fetched batch renders immediately from `chrome.storage.local`, and a background refresh only fires once the cache is at least 5 minutes old **and** the user has seen at least 85% of the cached cards — so a batch the user hasn't finished browsing isn't discarded early. A batch that's sat unfinished can still go stale, though (listings get adopted or removed), so once its cards haven't been checked in 3 days, the next new tab first asks the backend (`POST /api/validate-cats`, one RescueGroups request per up-to-100 ids) which of them are still available and drops the rest: every still-available unseen card is kept, `page` never advances, and any failure just serves the cache as before (issue #79). If a photo fails to load anyway, Tabby skips ahead to another unseen cat instead of leaving a broken image on screen.
- Browser-coordinate lookup with native postal-code fallback.
- Server-side 25 -> 75 -> 150 -> 250 mile radius ladder: widens the radius, deduplicating by cat ID across steps, until at least 40 unique cats are accumulated or the 250-mile step is reached, whichever comes first — 40 is a floor, not a target. Whatever's accumulated is then capped at 100 cats (closest-first) before being sent to the extension.
- RescueGroups `available/cats/haspic` query — only cats in "available" status with at least one photo are ever shown — plus nearest-first sorting, picture validation, organization join, and safe profile-url fallback.
- Listings whose most recent update is more than a year old are filtered out server-side, so Tabby never surfaces an abandoned or long-stale listing.
- "New" and "Senior" badges are computed server-side from optional RescueGroups fields — `availableDate` (with an adopted-then-returned branch keyed on `adoptedDate`) for New, `birthDate` with an `ageGroup` fallback for Senior. When the field an org needs isn't populated, that cat is simply excluded from the badge's evaluation rather than guessed at.
- Content-aware crop for portrait photos: a row-wise edge-energy heuristic finds the likely subject band instead of always anchoring to the top, via a small hostname-locked analysis-thumbnail proxy (`GET /api/photo-thumb`) that works around RescueGroups' CDN sending no CORS headers.
- "Share this cat" via the Web Share API, attaching the actual photo (fetched through a second hostname-locked, share-sized proxy, `GET /api/photo-share`, for the same CORS reason as the crop analysis above) alongside the cat's details, a Tabby tagline, and its RescueGroups profile link. Degrades to a link-only native share if the photo can't be attached, and to a clipboard-copy if the platform has no Web Share API at all.
- Save a cat via the heart icon on its photo: stores a snapshot (name, photo, rescue/profile links, etc.) in `chrome.storage.local`, not `.sync` — see the "Saved cats storage" note below for why — so a saved card still renders on the dedicated Saved cats page (`extension/saved.html`) even after the cat is adopted or drops out of the regular feed. Opening that page checks (same `/api/validate-cats` route) any saved cat not saved or checked in the last 3 days; one that's no longer available is marked "No longer listed" and loses its links.
- No third-party runtime dependencies; Node's built-in test runner.

### Saved cats storage (issue #43)

Saved cats persist via `chrome.storage.local`, not `chrome.storage.sync`. Sync would survive an uninstall or follow the user to a new device, which is a better fit for "save something to revisit indefinitely" — but `webstore/WEBSTORE.md`'s Permissions Justification table explicitly promises Chrome Web Store reviewers that Tabby's `storage` permission never uses `chrome.storage.sync` and that nothing is synced to Google's servers. Switching to sync would mean deliberately rewriting that reviewed privacy claim, not just a code change, so for now saved cats stay local-only. Revisit if cross-device persistence becomes a real ask.

## Run locally

1. Copy `.env.example` to `.env` and fill in your real `RG_API_KEY`. `.env` is gitignored and never committed — never place the key in extension code either.

   ```powershell
   Copy-Item .env.example .env
   # edit .env and set RG_API_KEY to your real key
   npm.cmd run start:server
   ```

   `start:server` loads `.env` automatically via Node's built-in `--env-file-if-exists` flag — no need to set the key inline on every run.

2. In Chrome, open `chrome://extensions`, turn on Developer mode, select **Load unpacked**, and select this `tabby` folder.
3. The backend URL is a build-time constant in `extension/config.js`, always `http://localhost:8787` in the repo itself (see "Production deployment" below for how a release swaps in the real URL without editing this file) — Settings only has a ZIP field and a "Use my location" button, no Backend URL field to configure.
4. Open a new tab and allow location, or enter a ZIP.

## Production deployment

Deploying the server is a separate step from packaging the extension; whatever host runs `server/index.js` (a `Dockerfile` is provided at the repo root — it has no build step, since the server has zero runtime dependencies beyond Node built-ins) needs these environment variables set:

- `RG_API_KEY` — set in the platform's secret manager, never committed.
- `ALLOW_ORIGIN` — the installed extension's exact `chrome-extension://<id>` origin, not `*`. Each store (Chrome Web Store, Edge Add-ons, ...) assigns its own extension ID even for an identical package, so once the extension is published to more than one store this needs a comma-separated list of every store's origin, e.g. `chrome-extension://elfpnkoboidkgahmoggodpnmekfodcig,chrome-extension://fieeoalehgckgnkohkdblljmgaemaiho` (Edge extensions also use the `chrome-extension://` scheme, not `edge-extension://`). The server reflects back whichever of these matches the incoming request's `Origin` header; an origin not in the list gets refused by the browser. This is only knowable once the extension has been uploaded to each store's dashboard at least once (that's what assigns the permanent ID), so it's normal to deploy once with `ALLOW_ORIGIN` unset (permissive, with a logged warning) and circle back to lock it down afterward — and to append to the list, rather than replace it, each time the extension is published to a new store.
- `NODE_ENV=production` — gates stack-trace logging in error responses. RescueGroups has only one API endpoint (`server/rescuegroups.js`'s `BASE_URL`); local dev, tests, and production all call the same live API, there is no separate dev/sandbox endpoint to select between.

The in-memory cache is correct as-is for the intended deployment target: a single persistent Node process (for example Render, Railway, Fly.io, or Northflank). It would need to be replaced with a shared cache (for example KV/Redis) only if the server is ever scaled to multiple concurrent instances, or moved to a serverless/edge platform (Vercel functions, Cloudflare Workers) where in-process state isn't reliably shared or persistent between requests — those platforms would also require restructuring `server/index.js` away from its current `node:http` `createServer` model.

`/api/nearby-cats` and `/api/validate-cats` (never cached: each call is one real RescueGroups request) are also rate-limited per client IP, sharing one budget (30 requests / 5 minutes, in-memory, same deployment assumption as the cache above) — a cache miss costs a real RescueGroups API call, so this bounds how much a script varying postal codes/coordinates can cost regardless of the response cache. The client IP is taken from `X-Forwarded-For` when present (Northflank and similar platforms terminate the real connection and forward, so `request.socket.remoteAddress` alone would otherwise be the platform's internal proxy address for every request), falling back to the raw socket address only when that header is absent, as in local dev. If a future host doesn't set `X-Forwarded-For` in front of this server, every request would be seen as one shared IP.

- `ALERT_WEBHOOK_URL` — optional. When set, the server posts a Discord-compatible webhook message (a JSON body with a `content` field) whenever upstream RescueGroups failures spike: 5+ failures within a rolling 10-minute window, with a 30-minute cooldown between alerts so a sustained outage doesn't spam the channel. Left unset, alerting is a no-op — this exists because a real RescueGroups connectivity incident once went undetected for hours with errors only reaching server logs.

Once the server has a real HTTPS URL, package the extension with:

```powershell
npm.cmd run release 1.0.0 https://your-deployed-backend.example.com
```

This bumps `manifest.json`/`package.json` to the given version and zips `manifest.json` + `extension/` for the Chrome Web Store (CI builds the same zip on every release tag via `npm run release:zip -- <backendUrl>`, which skips the bump) — it does not touch `server/` or its hosting environment. The `<backendUrl>` argument is required (must be `https://`) and is only baked into the **staged copy that gets zipped** — `extension/config.js` in the repo itself is never modified, so it always stays at `http://localhost:8787` for local dev and the test suite (which asserts requests go to `localhost:8787`). There's no manual edit-then-revert step needed for a release. The same zip is submitted to both the Chrome Web Store and Edge Add-ons — Edge is Chromium-based and needs no code changes.

## CI/CD

Four GitHub Actions workflows automate the release process end to end — see [RELEASE.md](RELEASE.md) for the step-by-step runbook:

- **`ci.yml`** — runs `npm run lint` and `npm test` on every push and pull request to `main`/`dev`, pinned to Node 26 (from `.nvmrc`) to match the Dockerfile. `main` has a ruleset (Settings → Rules → Rulesets) requiring this check to pass and requiring a pull request before merging — the workflow alone doesn't block anything, only the ruleset does.
- **`tag-release.yml`** — on a push to `main` that changes the `manifest.json` version, tags the commit `v<version>`, creates the GitHub Release with generated notes, and dispatches `release-zip.yml`. Other pushes do nothing.
- **`release-zip.yml`** — builds the store zip from the tag (`npm run release:zip`, i.e. `npm run release` without the version bump), validates it and attaches it to the Release. Uploading to the stores stays manual.
- **`deploy-verify.yml`** — on every push to `main` that touches `server/**` or `Dockerfile` (mirroring the `tabby` service's own Northflank build trigger), polls the live `/healthz` endpoint until its `sha` field (see below) matches the pushed commit, then smoke-tests `/api/nearby-cats`, `/api/validate-cats`, `/api/photo-thumb`, and `/api/photo-share` against production. A **green run is the signal that it's safe to build and submit the release to CWS/EWS** — since Northflank deploys in minutes and store review takes hours, the server is always live and correct well before any user's browser updates to a new extension version, as long as server changes stay additive/backward-compatible with whatever extension version is still in the wild.

`/healthz` reports `{ status: "ok", sha }`, where `sha` is Northflank's auto-injected `NF_DEPLOYMENT_SHA` runtime env var (the exact git commit of the running build) — `null` locally, where that variable is never set. This is what lets `deploy-verify.yml` confirm the *new* code is actually live, not just that some process answered the health check.

To manually smoke-test the unpacked extension against a real deployed backend (as opposed to packaging a release), temporarily edit `BACKEND_URL` in `extension/config.js` yourself, reload the unpacked extension, test, then revert the edit (`git checkout -- extension/config.js`) before committing anything or running the test suite.

## Version History

| Version | Date | Changes |
|---------|------|---------|
| 0.1.0 | 2026-08-19 | Initial Chrome Web Store submission: location/ZIP search with radius escalation, explore-another-area, adoption fee display, redesigned card layout |
| 2.1.0 | 2026-09-14 | Custom "Share via" menu (WhatsApp, Email, X/Twitter, Facebook, Reddit, Pinterest, Nextdoor, Copy link) replacing the single native-share-only button |
| 2.2.0 | 2026-09-18 | Design polish: settings panel spacing + floating-label ZIP/Save input group (#30), tagline moved beside the wordmark (#25), dropped the un-loaded Inter font (#42), focus-visible rings and hover transitions, ZIP field now filters non-digit input as you type |
| 2.3.0 | 2026-09-22 | "New" and "Senior" badges overlaid on cat cards (#40, #44); header menu (Explore/FAQ/Settings) and the settings-close control switched from text to icon buttons (#55); new FAQ page linked from the header (#50) |
| 2.4.0 | 2026-09-25 | Settings save button height and FAQ heading/question font styling fixed (#68); `photo-portrait-mild` crop threshold recalibrated against real photo dimensions (#64); "Save cats" heart toggle + Saved cats page with a click-to-enlarge lightbox (#43); single "View profile" link instead of a redundant duplicate when the rescue and profile URLs match (#51); offline-specific notice instead of a misleading one when there's no internet (#69); webstore screenshot harness now fetches real markup instead of a hand copy, and all 6 screenshots regenerated (#66) |
| 2.4.1 | 2026-10-16 | Stale-cache fix (#79): a cached batch that hasn't been checked in 7 days is verified against RescueGroups before the next new tab renders, and listings that were adopted or removed since are dropped (every still-available unseen cat is kept, and pagination never advances) instead of showing up with a broken photo; a photo that fails to load now skips ahead to another cat instead of leaving a broken image on screen; new `POST /api/validate-cats` backend endpoint (additive; an older server just means the check is skipped); PRIVACY.md discloses the periodic listing-id check; post-deploy smoke test, CI and release checklist now cover the new endpoint |
| 2.4.2 | 2026-12-08 | Removed listings clear out sooner: cached cats are rechecked against RescueGroups after 3 days instead of 7, and the Saved cats page now checks saved cats too, marking ones that are gone "No longer listed" and removing their links (prompted by a RescueGroups fraudulent-listing notice); PRIVACY.md and FAQ updated to match |

Add a row here as part of every release PR — see [RELEASE.md](RELEASE.md).

## Validation

```powershell
npm.cmd run format:check
npm.cmd run lint
npm.cmd test
```

Both run in CI as part of the same required `test` check; a lint failure blocks merge exactly like a test failure. Linting is `eslint.config.js`, no separate config file per directory — it enforces `no-eval`/`no-implied-eval`/`no-new-func`/`no-script-url` repo-wide (see the shared `dev.rules.security-code` rule) on top of `eslint:recommended`, with no stylistic lint rules beyond that. Formatting is Prettier (`npm run format`, config in `.prettierrc.json`), checked in CI by `npm run format:check` before lint.

Run the live tests against the real API before every release (see [RELEASE.md](RELEASE.md)) and before merging any change to search radius, pagination, or the RescueGroups query contract. `test:live` runs everything in `test-live/`: the pagination/radius contract and the by-id availability contract (`rescuegroups.live.js`), and the stale-cache revalidation flow end to end (`stale-cache.live.js`, which starts the real server in-process and drives the real `newtab.js` against the real API, so nothing needs to be running first). It requires a real `RG_API_KEY` (loaded from `.env`, same as `start:server`) and is excluded from `npm test`/CI by design:

```powershell
npm.cmd run test:live
```

`npm test` also includes `test/revalidation-integration.test.js`, which runs the real `newtab.js` (jsdom) against the real server with only RescueGroups faked, so the extension/server contract is covered in CI and not just each half against a mock of the other; `test-support/` holds the harness it shares with the live suite. `test/deploy-coverage.test.js` fails if a server route is added without a `deploy-verify.yml` smoke check and a mention here and in RELEASE.md, or if a file in `test-live/` isn't wired into `test:live`.

### Manual QA: simulating an old cache

The stale-cache check (issue #79) only fires for a cache that's 3+ days old, so seeing it in a real browser means aging one by hand. With the unpacked extension loaded and `npm run start:server` running on this branch, open a new tab, press F12, and in the console (type `allow pasting` first if Chrome asks):

```js
const { feedCache } = await chrome.storage.local.get("feedCache");
const old = Date.now() - 4 * 24 * 60 * 60 * 1000;
const fake = { ...feedCache.cards[0], id: "999999999999", name: "FAKE DEAD CAT" };
await chrome.storage.local.set({ feedCache: { ...feedCache, cards: [fake, ...feedCache.cards], fetchedAt: old, validatedAt: old } });
```

Reload the tab. The Network tab should show one `POST /api/validate-cats`, "FAKE DEAD CAT" must never appear, and re-reading `feedCache` should show it gone with `page` unchanged, `fetchedAt` still 4 days old, and `validatedAt` about now. Also worth trying: stop the server first (a cat should still render with no notice, and `validationRetryAfter` should be set about an hour out), and set a few unseen cards' `imageUrl` to a bogus URL (a broken photo should skip ahead silently).

The project design follows the architecture document in the parent workspace. The API key is intentionally absent from all source files.
