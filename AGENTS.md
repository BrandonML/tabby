# AGENTS.md
Rules version: 2026-12-13
Profile: A (public, store-published extension plus production API)
Type: extension + api

## 0. Global rules (read first)
Memory tools: `memory_search "dev.rules"`, then `memory_get dev.rules.index`. Follow them; this file only adds Tabby specifics.
If you have no memory tools: (1) work on a branch, open a PR, run `npm run lint` and `npm test` before merging, never push to `main`; (2) never commit secrets, add no dependency without justification, update every affected doc in the same PR; (3) ask before deploying, submitting to a store or anything irreversible.
If a rule here or in memory is wrong or missing, fix it (`dev.rules.maintenance`).

## 1. Snapshot
Tabby is a Manifest V3 new-tab extension (Chrome Web Store and Edge Add-ons) backed by a Node API on Northflank that proxies RescueGroups. Runtime: Node 26 LTS (`.nvmrc`, `Dockerfile` `node:26-alpine`). Merging to `main` auto-deploys the server when `server/**` or `Dockerfile` change; store submission is manual.

## 2. Commands
| Task | Command |
|---|---|
| Install | `npm ci` |
| Format | `npm run format` (Prettier, js/json/css; CI runs `npm run format:check`) |
| Lint | `npm run lint` (ESLint; `no-eval`, `no-implied-eval`, `no-new-func`, `no-script-url` enforced) |
| Test | `npm test` (`node --test`) |
| Live API test | `npm run test:live` (needs real `RG_API_KEY` in `.env`; manual only) |
| Server | `npm run start:server` |
| Release zip | `npm run release <version> <backendUrl>` (bumps versions, see `RELEASE.md`); `npm run release:zip -- <backendUrl>` builds the zip without a bump (used by `release-zip.yml`) |

## 3. Layout and repo rules
- `/extension` (Chrome + Edge): `manifest.json` permissions are exactly `["storage", "geolocation"]`; add none without a row in `webstore/WEBSTORE.md`'s Permissions Justification table. `extension/config.js` `BACKEND_URL` stays `http://localhost:8787` in the repo; only the staged copy that `npm run release` zips is rewritten (temporary manual smoke tests must be reverted before commit). Validate service worker registration and reactivation. Keep the new-tab UI minimal.
- `/server` (Node API): RescueGroups logic in `rescuegroups.js`; handle rate limits and empty responses; no unhandled rejections. Server changes stay additive and backward compatible (older extension versions keep calling the new server).
- `/webstore`: `WEBSTORE.md` (listing copy, permission justifications) and the screenshot capture harnesses. Not test-covered.
- `/benchmark`: manual perf scripts. Delete a script when the code it profiles is removed or rewritten.
- `/test`, `/test-live`, `/test-support`: tests, manual live tests, helpers.
- Protected: `.env*` (`RG_API_KEY` is injected, never hardcoded); `manifest.json` version only in a release PR, always with a matching `package.json` bump and a new Version History row in `README.md`.

## 4. Testing specifics
- Tier 2 example: editing `showNotice()` copy runs only `test/newtab.test.js`.
- Tier 3 additionally: manifest or permission changes, `server/`, `feedCache` or `settings` shape, any release PR.
- A change to search radius, pagination or the RescueGroups query contract also needs a one-time manual `npm run test:live` before merge.
- Manual QA for UI changes: load unpacked in `chrome://extensions`; open a new tab and confirm cards render; open Settings and confirm save/close; confirm no console errors in the service worker or new-tab page.
- `test/deploy-coverage.test.js` guards the deploy path filter; update it with any filter change.

## 5. Release and deploy
Runbook: `RELEASE.md`. Workflows: `ci.yml` (required check `test`), `tag-release.yml` (when the manifest version changes on `main`: tags `v<version>`, creates the GitHub Release, dispatches `release-zip.yml`), `release-zip.yml` (builds and validates the store zip from the tag and attaches it to the Release), `deploy-verify.yml` (waits for `/healthz` to report the commit SHA, then smoke tests). Northflank builds only when `server/**` or `Dockerfile` change; `deploy-verify.yml` mirrors that filter. Docs, extension-only and test-only merges deploy nothing: confirm and say so. Store submission needs Brandon's go-ahead.

## 6. Docs map (if you change X, check Y; then search the whole repo)
| Change | Check |
|---|---|
| User-visible behavior or UI | `README.md`, `webstore/WEBSTORE.md` copy, screenshots and promo assets (`.source.html` harnesses), FAQ page |
| Permissions or data use | `webstore/WEBSTORE.md` permissions table, `PRIVACY.md` |
| Server endpoints or env vars | `README.md`, `.env.example`, `RELEASE.md` smoke-test list, `deploy-verify.yml` |
| Release process or workflow names | `RELEASE.md`, `README.md` CI/CD section |
| Version | `manifest.json`, `package.json`, `README.md` Version History |
Large asset regeneration (screenshots): do it if feasible, otherwise open an issue naming what is stale (see issue #66 for the pattern).

## 7. Ask first (repo-specific)
Chrome Web Store or Edge submission, changing the Northflank service or its alert settings, anything that changes the production API contract for older clients.

## 8. Known gotchas
- `main` is protected by a ruleset requiring a PR and the `test` check; bundle several branches through `dev` only when deliberately shipping them together.
- Prettier formats `*.js`, `*.json`, `*.css` (config `.prettierrc.json`, ignores `.prettierignore`: markdown, HTML harnesses, `webstore/`, `manifest.json`). Run `npm run format` before committing; CI fails on `format:check`. Mass reformats go in their own commit.
- Runtime upgrade to the current Node LTS touches the production `Dockerfile`: do it as its own PR with a deploy-verify run.
