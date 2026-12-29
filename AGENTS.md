# UIUXskills — Agent instructions

This is the source for [uiuxskills.com](https://uiuxskills.com): a platform for browsing, generating, and using DESIGN.md bundles paired with calibrated Claude prompts. Users paste a URL, a 3-worker AI pipeline produces a validated DESIGN.md spec + companion prompt, and the result is published to a searchable library.

---

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

---

# Git workflow: commit directly to main

The user has granted standing permission to push directly to `main`. **Do not create or use `claude/*` (or any other feature) branches**, even when the harness assigns one. Workflow for every change:

1. Make the edit on `main` locally (`git checkout main && git pull origin main` first if not already there).
2. Commit with a clear message.
3. `git push origin main`.
4. Do not open a pull request. Every push triggers a production Vercel build automatically.

Rationale: solo project, preview deploys are intentionally restricted to `main` in `vercel.json` (production env vars aren't scoped to previews), so feature branches add friction with no upside.

Override only if the user explicitly asks for a branch + PR for a specific change (e.g., "open a draft PR so I can review before merging").

---

# Commands

pnpm only. The repository has a Node test suite (`*.test.ts`, run through
`tsx`); run `pnpm test` as well as `pnpm typecheck` and `pnpm lint` after
runtime changes.

| Command | Use |
|---|---|
| `pnpm dev` | Dev server. `INLINE_TASKS=true` runs the 3-worker pipeline in-process (no QStash). |
| `pnpm bench` | Generation benchmark (`scripts/bench-generation.ts`): runs fixed sites through scrape → extract → author → lint → Jev, no DB; `--compare a.json b.json` diffs two runs. Needs Firecrawl + Gemini keys in `.env.local` (or `AI_PROVIDER=openrouter`); spends credits (~4 Firecrawl credits a site). Behind an HTTPS proxy add `NODE_USE_ENV_PROXY=1`. Run it before and after pipeline changes; per-site Jev scores move ±5 between identical runs, so judge the median and mean, not one site. |
| `pnpm test` | Node test suite. The script supplies synthetic local `DATABASE_URL` and internal-task values; it does not require a reachable database. One browser test (`measure-page-copy.test.ts`) runs `MEASURE_PAGE_SCRIPT` in Chromium: run `pnpm exec playwright install chromium` once, or it skips locally. CI sets `REQUIRE_BROWSER_TESTS=1`, so there a missing browser fails. |
| `pnpm typecheck` | `tsc --noEmit` — the first check after any edit; needs no env vars. |
| `pnpm lint` | `eslint .`. Next 16 does not run ESLint during builds, so run this explicitly; the current baseline has three unrelated warnings. |
| `pnpm build` | `next build`. Imports `src/lib/env.ts`, which Zod-validates env **at import time**, so `DATABASE_URL` must be set or the build throws. |
| `pnpm db:generate` | Drizzle diff of `schema.ts` vs the last snapshot → new migration file. Offline (no DB). Run after any schema change. |
| `pnpm db:migrate` | Apply migrations (three-phase — see Database). Needs DB access. |
| `pnpm db:check` | Database integration checks (`scripts/db-checks/`). Throwaway DB only: it writes rows. CI runs `db:migrate` twice plus this on a fresh Postgres; use `MIGRATE_SSL=disable` for a local one. |
| `pnpm db:push` | Applies schema without a migration file — avoid on shared/prod DBs; it causes snapshot drift. |
| `pnpm db:studio` / `pnpm db:seed` | Drizzle Studio / seed data. Need DB access. |

Every `db:*` command except `db:generate` hits the pooler on port 6543 — blocked on Deloitte office WiFi, so tether to a hotspot.

---

# Architecture overview

## Generation pipeline

Three QStash task workers run the generation pipeline, plus a fourth background quality worker:

1. `POST /api/internal/tasks/scrape-and-extract` — Firecrawl scrapes the URL + fixed 1440×900 screenshot after the page settles (`src/lib/ai/screenshot-wait.ts`: load, fonts, intro animations and loader screens, 2–15s), and an `executeJavascript` action measures the rendered page (`src/lib/generator/measure-page.ts`: computed styles, CSS rules, head, copy samples). `measure-analysis.ts` turns that into facts (colour roles, type scale, spacing base, shadows, motion, breakpoints, contrast, copy, absences) for the prompts; Gemini 3.1 Flash-Lite extracts brand tokens (palette, typography, components, design styles, category) and a business profile from the page copy (`src/lib/ai/business-profile.ts`: business type and industry from fixed lists, niche, offerings, features, pricing model, keywords; stored in `bundles.business_profile`, null until extracted), and `verify-confidence.ts` re-labels each token observed/inferred against the measurement. Check the script on a real site with `pnpm tsx scripts/check-measure-page.ts <url>`. A second Firecrawl pass runs the same script at phone width (390×844 screenshot viewport; Firecrawl reports 360px) in parallel with the desktop capture; `compareViewports()` turns the two into the desktop-vs-phone table that code puts at the top of `## Responsive`. It never fails the run. Extraction also sees up to three more views (`ScrapeResult.views`): a full-page desktop screenshot (Firecrawl lays the page out 100000px tall, so scrolling does nothing; one `fullPage` screenshot action returns the whole page and `sliceRanges()` in `gemini.ts` cuts up to three 1800px slices below the first screen), the phone screenshot, and one subpage screenshot (`SUBPAGE_SHOT_ORDER`: pricing first, then signup, product, docs), taken in parallel with the subpage batch. Values seen only in those views are labelled inferred. The full-page view is dropped when the screenshot gate swapped in a recovered frame. Cost: about 1.3 more Firecrawl credits a site; benchmark Jev scores were unchanged (median 86 → 85, within noise). Hover/focus/active/disabled rules are kept only when their selector (minus the state) matches a visible button, input or link outside cookie, consent, chat and modal overlays, at most three per component × state.
2. `POST /api/internal/tasks/author-design-md` — Gemini 3.1 Flash-Lite writes the DESIGN.md; `@google/design.md` lints it. Code, not the model, adds `## Known Gaps` at the end (`src/lib/ai/known-gaps.ts`: what was not measured, unread stylesheets, missing component states, font licences) and carries measured `font-feature-settings` onto typography tokens as `fontFeature` (`font-features.ts`, plus a `numeric-tabular` level when the page uses `tnum`). The optional Motion, Responsive, Accessibility and Brand Assets & Channels sections are written only when `optionalSections()` in `measure-analysis.ts` finds measured evidence for them; Accessibility records fixes to the brand's own contrast failures as deviations.
3. `POST /api/internal/tasks/generate-companion` — Claude Sonnet 4.6 writes the companion system prompt.
4. `POST /api/internal/tasks/refine-design-md` — background quality loop, enqueued by author-design-md *after* the job has completed (the user never waits on it): TypeSafe Jev scores each section, Gemini rewrites only the failing ones, and a rewrite is kept only if the score rises and no lint errors are added. Writes only if the DESIGN.md is unchanged since it started.

With `TYPESAFE_API_KEY` set, Jev first checks that the screenshot shows the real page rather than a loading screen, blank screen, notice or covering popup (`src/lib/quality/screenshot-ready.ts`; calibrate with `scripts/calibrate-jev-screenshot.ts`). If not, one live browser capture runs (`src/lib/ai/live-capture.ts`): a Firecrawl Interact session, i.e. a real Playwright page we drive with code, which clears what stands in front of the page (`src/lib/ai/page-gates.ts`: age checks answered with 06/06/1985, cookie banners refused, country pickers set to US or Global, "enter" screens, popups; iframes covering the page included), takes 3 frames, hides a full-screen loader that is still stuck before the last one, and measures the page. One Gemini Flash-Lite call (`pickScreenshotFrame()`) picks the frame that shows the page; its measurement replaces the first one, and after an age check, country picker or enter screen its text does too. It exists because some loaders never finish in Firecrawl's scrape browser however long the wait (2025.unseen.co stops at 69%). Cost: 2 credits a minute, one-minute minimum; the plan's 5-concurrent-jobs cap counts these sessions, so opening one retries for ~9s, and a session that can't be opened falls back to `captureFrames()` (5 scrape frames over ~15s). Check it on real sites with `pnpm tsx scripts/check-live-capture.ts <out-dir> <url>…`. Known not to work: browser-support notices (santionispirits.com) and 3D sites too heavy for a browser without a GPU (bruno-simon.com, emotion-agency.com): upload a screenshot. Admin Re-capture always uses the live capture, and by default then re-runs the pipeline with `live: true` so DESIGN.md and the companion match the new screenshot. At most one check, one capture and one pick per run, never a loop. If no frame works, extraction runs without the screenshot, review notes say so, and the run is never auto-published. Jev also (a) checks extracted tokens against the screenshot in scrape-and-extract and corrects the main button colour, light/dark tag and button radius when both option orderings agree, and (b) computes the quality score in author-design-md, which replaces the coverage score in `bundles.coverage_score` and drives the submit (50) and auto-publish (70) bars in `owner-actions.ts`. All Jev question wording lives in `src/lib/quality/design-md-questions.ts`; calibration scripts are `scripts/calibrate-jev*.ts` (`calibrate-jev-sections.ts` covers the optional sections, which published bundles predate; behind an HTTPS proxy add `NODE_USE_ENV_PROXY=1`); existing bundles are re-scored with `scripts/backfill-quality-scores.ts`. Every Jev failure falls back to the old behaviour.

After scrape/extract persists the shared phase payload, it dispatches authoring
and companion work in parallel. `src/lib/queue/` handles dispatch.
`INLINE_TASKS=true` bypasses QStash only in local development/test; production
requires signed QStash deliveries.

Gemini-owned extraction and authoring calls use direct Gemini by default.
`AI_PROVIDER=openrouter` is an explicit, opt-in transport selection for those
calls and requires `OPENROUTER_API_KEY`; it is not an automatic fallback and
does not affect Firecrawl or the direct Anthropic companion worker.

## Database

Supabase Postgres 17 via Drizzle ORM. Schema at `src/lib/db/schema.ts` — 17 tables, 7 enums, and 7 triggers (vote counting, slug uniqueness, etc.). Row Level Security is enabled on every table (deny-by-default, no policies); the app connects as the table-owner role and bypasses it, so RLS is transparent to the app. See `docs/DATABASE-SECURITY.md`.

**Critical:** the connection uses the transaction pooler (port 6543) through **node-postgres (`pg`)**, not postgres-js. A pg client runs one query at a time and the pool gives each query or transaction its own client, so nothing is pipelined (Supabase's pooler stops answering pipelined connections) and transactions need no special setting. pg never creates named prepared statements unless a query is named, which the app never does, so transaction mode is safe. Raw `db.execute(sql`...`)` returns a `QueryResult`: read `.rows` (or `rowsOf()` from `client.ts`). One-off scripts in `scripts/` still use postgres-js with a single connection.

**Migrations run in three phases** via `pnpm db:migrate` (`scripts/migrate.ts`), not just the Drizzle folder:

1. `0000_init.sql` — extensions + validation functions that the `schema.ts` CHECK constraints call (`all_valid_tools`, `all_valid_design_styles`, `all_valid_hex_colors`, …).
2. Drizzle migrations in `_journal.json` order.
3. `9999_triggers_and_seed.sql` — triggers + category seed.

`0000_init.sql` and `9999_triggers_and_seed.sql` are hand-written (NOT drizzle-generated) and both re-run on every `db:migrate`, so keep them idempotent. A new table must include `.enableRLS()` in `schema.ts` so the generated migration keeps RLS on.

## Auth

Firebase Auth. Server-side token verification via Admin SDK (`src/lib/auth/`); client-side sign-in via Firebase JS SDK. Authorization is via **boolean flags on the `users` table**, not a role enum: `is_editor` (privileged actions — unlimited rate limit, and a one-click Publish button on their generated result after checking the captured screenshot; generations never publish themselves, except admin bulk uploads and the Awwwards backfill, both still gated by the auto-publish bar) and `is_verified_creator`. The editor gate is enforced in `src/lib/auth/session.ts`.

**Content gate:** signed-out visitors can generate, browse and see the token preview, but the full DESIGN.md, companion prompt, copy, zip and export need an account. `src/lib/bundles/gate.ts` (`redactBundleForViewer`) is the single place that decides this. The ISR detail page always renders the gated version; `GET /api/bundles/[slug]` (session-aware, `private, no-store`) serves the full one to signed-in viewers; `/library/[slug]/raw` is always teaser-only; `/export` requires auth. Any new endpoint that returns `designMd` or `companionPrompt` must go through the gate.

Google sign-in uses `signInWithRedirect` (not popup — see the comment in `src/lib/ui-data/mockAuth.ts`) against the custom auth domain `NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN=uiuxskills.com`. That requires `next.config.ts` to proxy **both** `/__/auth/:path*` and `/__/firebase/:path*` to `designmd-2ff95.firebaseapp.com` — see the gotcha below and `TECH-STACK.md` for the full failure mode.

## Feature flags

The previous `PHASE_2_SHELVES_ENABLED` flag (formerly in `src/lib/ui-data/featureFlags.ts`) has been removed. Phase 2 surfaces (CLI shelf, skills/agents/MCPs) are currently not rendered. The discovery pipeline is live: `/api/cron/discover` (Vercel cron, Mondays) queues a `discover-fetch` per source (Hacker News Show HN, rising GitHub repos; Reddit not wired), each new candidate gets a `discover-classify` Claude Haiku call (`src/lib/discovery/classify.ts`), and editors review ranked candidates at `/admin/discovery`, where Generate starts the normal pipeline as the editor's private draft (`autoPublish: false`). Separately, a daily cron (`/api/cron/awwwards-backfill`, `src/lib/discovery/awwwards-backfill.ts`) walks Awwwards Sites of the Day back one year and starts at most 10 generations per UTC day for winners scoring 7.40 / 10 or more (newest first, so each new winner is scored before the backlog), as auto-publish *economy runs* (`src/lib/generator/economy-run.ts`: the job's batchId is its Awwwards candidate's id; the companion uses Claude Haiku 5.5 and a bot-blocked site fails without the enhanced-proxy retry). Every winner it looks at is recorded as an `awwwards` candidate, so nothing is fetched or generated twice; the exceptions are a winner whose Awwwards page couldn't be read (retried the next day) and one whose generation failed on our side (re-run on a later day, at most 3 runs, counted in the daily limit). Starts take an advisory lock, so concurrent runs can't pass the limit. Only an Awwwards refusal switches the run to paid Firecrawl fetches. A failed run, a missing editor, or two blocked runs in a row email `ALERT_EMAIL` (`backfill-alert.ts`).

## Search

Orama in-process full-text index (`src/lib/search/`), built lazily from published bundles on first request and cached for 5 minutes per server instance; status changes invalidate it. Served from `GET /api/search`. There is no build step. The business profile is indexed as text and as two filters: `GET /api/search?type=<business type>&industry=<industry>` (`q` optional when a filter is given; unknown slugs return 400 with the allowed list). The library page filters by the same industry (`/library?industry=<slug>`, labels in `src/lib/ui-data/industries.ts`), cards show it in place of the old nine categories when it isn't `other`, and related skills match on it first. `robots.txt` allows `/api/search` so agents can use it. `llms.txt` documents these for agents and tags each skill with its business; `/library/[slug]/raw` and the detail page's JSON-LD carry the profile too. Bundles made before profiles existed are filled with `scripts/backfill-business-profiles.ts` (1 Firecrawl credit + one Flash-Lite call each; `--in/--out` JSON mode when there is no `DATABASE_URL`).

## Rate limiting

Upstash Redis gates `/api/generate`: anonymous clients receive one free generation per IP plus a 3/hour hard abuse ceiling; signed-in users receive 10/hour; editors are unlimited. Before a signed-out visitor's first run, `/generate` offers "Sign up or sign in" or "Use my free preview"; after the free run the server answers 429 and the page opens the sign-in modal. The draft a free run leaves (no owner, `personal`) is claimed when that browser signs in; drafts still unclaimed after 30 days are archived hourly by the `warm-db` cron (`src/lib/generator/anon-draft-cleanup.ts`).

---

# Key file locations

| What | Where |
|---|---|
| DB schema | `src/lib/db/schema.ts` |
| Drizzle queries | `src/lib/db/queries/` |
| AI author prompts | `src/lib/ai/generate-design-md.ts`, `src/lib/generator/` |
| Jev quality checks + rewrite loop | `src/lib/quality/`, `src/lib/generator/refine-design-md.ts` |
| Gemini extraction | `src/lib/ai/gemini.ts` |
| Live browser capture, age checks and popups | `src/lib/ai/live-capture.ts`, `src/lib/ai/page-gates.ts` |
| QStash workers | `src/app/api/internal/tasks/` |
| Design tokens | `src/lib/ui-data/tokens.ts` |
| Auth helpers | `src/lib/auth/` |
| Rate limiting | `src/lib/rate-limit/` |
| Shell / nav | `src/components/ui/Shell.tsx` |
| Migration runner + SQL phases | `scripts/migrate.ts`, `src/lib/db/migrations/` |
| Database security / RLS | `docs/DATABASE-SECURITY.md` |
| Restoring the database | `docs/RESTORE.md` |
| Copy guide: names, product truths, voice | `docs/COPY.md` |
| Server error alerts | `src/instrumentation.ts`, `src/lib/monitoring/error-alert.ts` |
| Discovery (sources, classifier, review) | `src/lib/discovery/`, `src/app/admin/discovery/` |
| Transactional email | `src/lib/email/` (`notify.ts` decides who gets what) |
| CI | `.github/workflows/ci.yml` |

---

# Constraints and gotchas

- **Vercel worker timeouts (Pro: 300s standard / 800s Fluid)** — `scrape-and-extract` and `author-design-md` each pin `maxDuration = 300s` with 290s watchdogs; `generate-companion` pins 180s. The split preserves parallelism and retry isolation, not an old 60s cap. Don't collapse workers.
- **Runtime/dependencies** — Next.js is pinned to 16.4.6, React to 19.2.8, and `package.json` pins Node.js `26.x` (`engines.node`), which Vercel uses over the Project Settings value; CI runs the same major. Keep it a pinned major (not `>=`) so Vercel never jumps majors on its own. The latest production audit (2026-12-11) has no critical findings and two known highs: `zod@3` (fix needs the zod 4 major upgrade) and `@grpc/grpc-js@1.9` pulled in by `firebase/firestore`, which the app never imports. Transitive fixes are pinned in `pnpm.overrides`; re-run `pnpm audit --prod` when changing dependencies.
- **Don't move the app back to postgres-js** — it pipelines queries down busy connections, which Supabase's transaction pooler stops answering (`/admin/users` hung at the 300s limit), and turning that off with `max_pipeline: 0` broke every `db.transaction` (2026-12-13: the batch supervisor and every dispatch failed for about an hour, and writes on affected connections were rolled back). `client.ts` uses `pg` for that reason; it also strips `sslmode` from `DATABASE_URL` (recent pg reads `sslmode=require` as full certificate verification, which the pooler's certificate fails) and handles the pool's `error` event (an unhandled one crashes the function). `pnpm db:check` runs real transactions; don't push past a red CI `database` job.
- **`@google/design.md` external package** — `next.config.ts` includes `outputFileTracingIncludes` to ensure Vercel bundles the YAML data files. Don't remove that config.
- **Custom Firebase auth domain needs two rewrites, not one** — `next.config.ts` must proxy both `/__/auth/:path*` and `/__/firebase/:path*` to `designmd-2ff95.firebaseapp.com`. The OAuth handler page (served via the `/__/auth/*` rewrite) itself fetches `/__/firebase/init.json` to bootstrap its own `firebase.initializeApp()`; if that second rewrite is missing, the fetch 404s against our own app and `signInWithRedirect` silently strands — browser lands back on the app signed out, no error, no `/api/auth/session` call. If Google sign-in ever regresses this way, check Network for that 404 first. Note the reserved URLs also depend on the Firebase Hosting site having *content deployed*: a Hosting site that exists but has zero releases returns Firebase's "Site Not Found" for `/__/firebase/init.json` while `/__/auth/handler` still 200s (it is served by the Auth backend, not Hosting). This bit us on 2026-08-18 and was fixed by deploying a one-file placeholder site (`firebase deploy --only hosting --project designmd-2ff95`). Health check: `curl -s -o /dev/null -w "%{http_code}" https://uiuxskills.com/__/firebase/init.json` must return 200.
- **firebase-admin must stay `require()`-loadable on Vercel** — Next loads `firebase-admin` as an external (CJS `require()`) module. `firebase-admin@14` pulls `jwks-rsa@4` → `jose@^6`, and `jose@6` is ESM-only, so `/api/auth/session` and `/api/me` crashed at runtime with `ERR_REQUIRE_ESM`: every sign-in completed at Google but the session-cookie exchange 500'd, so all users appeared logged out (2026-08-18 incident, fixed in `11eb228`). Local dev does NOT reproduce this — modern local Node (≥22.12) supports `require(esm)`, Vercel's runtime path does not. `package.json` therefore pins `pnpm.overrides` `"jwks-rsa>jose": "^5.10.0"` (jose@5 is dual CJS/ESM; jwks-rsa only uses `importJWK`/`exportSPKI`, API-stable across v5/v6). Do not remove that override while `jwks-rsa` still `require()`s `jose`. After any dependency upgrade touching server-side packages, check production Runtime Logs/Errors (`get_runtime_errors`) for module-load failures — they will not show up locally.
- **Deloitte corporate WiFi blocks port 5432/6543** — tether to a phone hotspot for any direct DB operations from a work machine.
- **ESLint is not part of Next 16 builds** — `pnpm lint` runs the flat ESLint config directly. Treat new warnings as regressions; the three current unrelated warnings (down from four) are documented in the security release evidence.
- **No `.env.example` yet** — required env vars are documented in `README.md` and `TECH-STACK.md`.
