# Shiori as a Hina module: conformance report

> **Update 2026-12-30 (version 0.2.0):** re-run against Hina `4dc3287` (21 passed, 0 failed, 11 skipped). Since the report below: scheduled work asks `ctx.connected`, and `tag_library` and `tag_counts` are no longer shared (each row has a workspace and an account), so the manifest declares no `sharedTables`. Never run on Linux, real Google or Gmail.

Written 2026-12-21 for the Hina maintainer and the owner. This is the report the Hina module guide asks for (its part A7 and the checklist in part B).

What was checked, and how:
- **Statements about Shiori** were checked against Shiori's code, test runs and the build's task reports. Test counts say whether they were run for this document or come from a dated report.
- **Statements about the Hina shell and host** come from **reading their source** in the Hina repo at commit `274338d` (2026-12-21, clean tree). Nothing of Hina was run against Shiori except the conformance kit (section 1). The list is in section 2, "Verified from the shell and host source".
- **Never run:** the real shell in a browser, real Gmail, real Google OAuth, a real AI model, a real Redis. They are in section 6.

## Summary (guide A7)

| Item | Answer |
|---|---|
| Branch and last commit | Stage A (schema) and Stage B (module, jobs, tools, manifest) are merged to `main` (merge commit `9365f26`, CI green). Stage C (frontend plugin) is on `feat/hina-c-frontend`, not pushed; its last code commit is `b9a40ac`. This report is committed on top of it. |
| Not committed | `Backend/src/db/prisma.ts` has a local, uncommitted change (a UTC session pin) that is not part of this work and is never staged. |
| Kit result | 21 passed, 0 failed, 11 skipped (section 1). |
| Mounted? | Not yet. The kit has 0 failures, but the manual items need a person, and the real Hina shell has been read, not run; real Gmail and real Google OAuth have not been tried (section 6). |
| Questions for Hina | Section 8 (only what the source does not answer). |

### Part B checklist, one answer per item

| Part B item | Answer |
|---|---|
| 1. Check the base | The clean baseline was green: backend 373 of 373, frontend lint and build clean, AI service 47 OK. Dead folders: `client/` and `worker/` held only a `.gitignore` each, both removed; `merge/` is git-ignored and untracked, left on disk. README cut from 5430 lines to a short one. CI was green on `main` after the Stage B merge. **Not done:** the OAuth flows and the UI were not run by hand against real Google or Gmail. The one thing that broke for a person: `npm run dev` now refuses to start with the old environment names (section 5). |
| 2. Schema | Section 4. `connections` is unique per workspace, `run_jobs` is new, `tag_library` and `tag_counts` are shared. |
| 3. Identity | Inside Hina the person comes only from `ctx.auth.getAuth(req)` (`src/module/auth.ts`). Register, verify, login and login-identity routes and the session code are standalone only and the module graph check refuses to reach them. A Gmail connection is not a login; the connect flow is kept. Callback address: section 5. |
| 4. Secrets | Gmail tokens stay encrypted with `CRYPTO_SECRET`; Google client id and secret are config keys. Logs hold error name and code only; tests with a recording logger assert that codes, states, tokens, scopes and error texts never appear (`connectLink.test.ts`, `logging.test.ts`). |
| 5. Background work | `ctx.jobs` only (`schedule`, `handle`, `enqueue`); no Redis, BullMQ, node-cron or socket.io is reachable from `src/hina.ts` (graph check). The screen polls `job-status`. Standalone keeps BullMQ, node-cron and sockets behind the same interface. |
| 6. Tools | Six tools (section 3). `shiori.delete_message` is not built. There is no send tool. |
| 7. AI service | Reached by a config URL, not `ctx.ai`. What happens when it is off: section 3. |
| 8. Plugin, fixture, conformance | Plugin built and checked, fixture in `Backend/hina.conformance.json`, kit run, this document. |

---

## 1. Command and output

### The kit

Run from the Hina repo, with the scratch Postgres on port 55432 already started (`dev-db.ps1 start` in the Hina repo):

```powershell
corepack pnpm --filter @hina/conformance check <path to the Shiori repo>\Backend
```

The kit was re-run twice on 2026-12-21 (the second time after the final-review fixes, with an identical result) against the current branch (`hina.module.json` with its `web` block, six tools). Exit code 0. The output is pasted as printed; only the two machine paths in the first two lines are replaced by placeholders.

```
> @hina/conformance@0.0.1 check <Hina repo>\packages\conformance
> tsx src/cli.ts "<Shiori repo>\\Backend"

C1   PASS ok
C2   PASS ok
C3   PASS ok
C4   PASS ok
C5   PASS ok
C6   SKIP lint rule, added with the module CI template
C7   PASS role sees only its own schema
C8   SKIP lint rule, added with the module CI template
C9   SKIP manual review
C10  SKIP host leak report, S2
C11  PASS ok
C12  PASS ok
C13  PASS alice tool/route 1/1, bob tool/route 0/0
C14  PASS rows visible to the other workspace after forged writes: 0
C15  SKIP needs a copy of real data, S3
C16  PASS disabled route 404, disabled tool 404, rows 1 -> 1
C17  PASS ok
C18  PASS ok
C19  PASS propose wrote 0 rows, description string
C20  PASS rows 0 -> 1, replayed=true
C21  PASS rows after undo 0, expected 0
C22  SKIP manual review
C23  SKIP manual review
C24  PASS ok
C25  PASS 6 tools offered, write via MCP wrote 0 rows
C26  PASS error 404 application/problem+json; charset=utf-8; unauth 401
C27  PASS health 200, module ok=true
C28  PASS served under /m/<id>; standalone (/) is proven in S3 by the standalone shell
C29  SKIP standalone shell, S3
C30  SKIP standalone auth, S3
C31  SKIP frontend, S2
C32  SKIP frontend, S2

21 passed, 0 failed, 11 skipped (manual or later sprints)
```

The kit is run locally only. It is not a CI job, because Shiori's CI cannot read the Hina repo (owner's decision, recorded in the build ledger).

### What the skipped checks have instead

| Check | Skipped because | What covers it in Shiori |
|---|---|---|
| C6, C8 | lint rules not in the kit yet | `npm run check:module` walks every file reachable from `src/hina.ts` (72 files) and fails on `process.env`, `console`, `dotenv`, sessions, sockets, Redis, cron and standalone code. `bullmq` is allowed only for its `UnrecoverableError` class. |
| C9, C22, C23, C31, C32 | manual | Section 2. |
| C10 | host leak report (Hina S2) | `createModule.test.ts`: after `onShutdown()` no database, runtime, queue, publisher or timer is left, and a second module can be created. |
| C15 | needs a copy of real data | Not done (section 4, section 6). |
| C29, C30 | standalone shell (Hina S3) | `standalone.test.ts` boots the real standalone shell on the same `createModule`; the existing auth tests still pass. Not run through the kit. |

### Shiori's own commands

| Command (from) | Result | Where the number comes from |
|---|---|---|
| `npm test` (`Backend`), with `SHIORI_RLS_ADMIN_URL` pointing at a Postgres superuser URL | 675 tests, 675 passed, 0 failed, 0 skipped (the row-level-security suites ran) | run 2026-12-21 on the current branch against the Hina scratch Postgres and the development database. It was 669 at the Stage B merge; Stage C added 2 manifest tests and the final-review fixes 4 (`labelsAiOff.test.ts`) |
| `npm run typecheck` (`Backend`) | clean | run 2026-12-21 |
| `npm run check:module` (`Backend`) | passed, 72 files reachable from `src/hina.ts` | run 2026-12-21 |
| `npm run lint` (`shiori-frontend`) | clean | run 2026-12-21 |
| `npm run build` (`shiori-frontend`) | builds (`tsc -b && vite build`) | task C4 report, 2026-12-21 |
| `npm run build:plugin` (`shiori-frontend`) | builds `Backend/web/dist/plugin.js`, `plugin.css` and `fonts/` | task C4 report, 2026-12-21 |
| `npm run check:plugin` (`shiori-frontend`) | passes: `plugin.js` 202.2 kB (gzip 62.0 kB), `plugin.css` 48.9 kB, fonts 241.0 kB in 10 files | run 2026-12-21 |
| `node scripts/check-plugin-bundle.test.mjs` (`shiori-frontend`) | 9 of 9 | task C4 report, 2026-12-21 |
| `npx playwright test --workers=4` (`shiori-frontend`) | 1089 passed, 18 skipped, 1 failed (`labels.spec.ts:345`, below) | run 2026-12-21 after the final-review fixes (1073 in the C4 report, plus 16 new specs) |
| `node scripts/check-conformance-doc.mjs` (repo root) | ok | run when this file was written |

Notes on the numbers:
- The Playwright failure is `e2e/labels.spec.ts:345`, "a focused field has one ring". It reads a border colour while it is still transitioning. It is an existing standalone spec that Stage C did not touch. It is intermittent: it also fails on the tree before the final-review fixes (2 of 4 runs alone), and passes on other runs. The 18 skips are the screenshot specs (`@shots`), skipped as before.
- With `SHIORI_RLS_ADMIN_URL` unset, the row-level-security suites are skipped with a printed reason and the counts are lower. In CI that variable is set and the suites must run.
- CI on `main` after the Stage B merge: green (2026-12-20). The Stage C commits are not pushed, so CI has not run on them.

---

## 2. Manual items

- **C9, no middleware, no own pool.** The router built by `createShioriRouter` (`src/module/router.ts`) installs no helmet, CORS, body parser, 404 or error handler. A test walks the router's layers and every route's handler stack and fails on any of those (`moduleRouter.test.ts`). The only database pool comes from `ctx.db.createPool(pg.Pool)` in `createModule.ts`; the graph check refuses `db/prisma.ts`, which is the standalone client. **One departure:** the two reply routes carry a per-user limit of their own (section 3).
- **C22, untrusted text.** `shiori.search_messages` returns `messages[].subject`, `messages[].from` and `messages[].snippet` in `untrusted`; `shiori.suggest_reply` returns `suggestion.subject` and `suggestion.body`; `shiori.list_inbox_summary` returns an empty list (mailbox addresses and label names are the person's own). The manifest schema has no field for these paths, so the tool descriptions say "untrusted" and the paths are returned from `run` as the contract's `ReadTool` allows. Format used: `messages[].subject`; the host passes the strings through unparsed (section 2, question 10).
- **C23, risk tiers.** The three writes (`shiori.create_draft`, `shiori.apply_label`, `shiori.archive_message`) are `confirm` and undoable. No write is `auto`. No `secure` tool exists because Shiori has no delete and no send (the build has no code that calls a send method of a mailbox; `gmailNoSend.test.ts` records every attempt).
- **C31, frontend shape.** The plugin entry (`shiori-frontend/src/plugin/index.tsx`, built to `plugin.js`) exports `nav` (Dashboard, Emails, Labels, Settings), `routes` (those four, plus `/connect/google` with no nav entry, plus a redirect from `/`, plus a `/*` catch-all that redirects to the dashboard: 7 routes) and `createApiClient(baseUrl, fetcher)`. Every link comes from `basePath` and every request from `api.baseUrl` and `api.fetch`; the built `plugin.js` contains no build-time address. All CSS is scoped under `#shiori-root` (a build step prefixes every selector and `check:plugin` fails on any selector outside it, on `@layer` and on `@import`). React, ReactDOM, the JSX runtime and React Router come from `window.HinaShared`; none is bundled. Tested against a **stand-in** for the shell (verbatim shell stylesheet, shell grid, `HinaShared` built from this repo's own React, a fetcher that adds a bearer): a non-default base path, 390 to 1440 px with no horizontal overflow, the shell's own styles unchanged before and after the plugin's CSS loads. The shell's source was read (below) and the stand-in copies its stylesheet and its route handling; the plugin has not been loaded by the real shell in a browser (section 6).
- **C32, lazy load and unmount.** Tested in the same stand-in with a probe that records every listener, timer and observer the plugin adds. After three mount and unmount cycles the listener set is the same as the baseline; no poll timer, toast timer, debounce, interval or observer survives; a message drawer left open unmounts cleanly; nothing in `<html>`, `<body>` or the host's root changes. Two things remain and are asserted exactly: one inert `message` listener on `window` that the bundled axios adds once per load (a second after a hot reload), and react-query's 5-minute cache timers, one per cached query. A host without `window.HinaShared` gets one `console.error` and no uncaught error.

### Verified from the shell and host source

Read in the Hina repo at commit `274338d` (2026-12-21): `apps/shell/src` (`main.tsx`, `App.tsx`, `ModuleHost.tsx`, `modules.ts`, `Shell.tsx`, `session.tsx`, `styles.css`) and `apps/host/src` (`host.ts`, `auth.ts`, `jobs.ts`, `db.ts`, `problem.ts`, `tools.ts`, `mcp.ts`), plus helmet 8.3.1's defaults. **Read, not run.**

| Topic | What the source says | What Shiori does about it |
|---|---|---|
| `window.HinaShared` | `{ React, ReactDOM, ReactJSXRuntime, ReactRouterDOM }`, set in `main.tsx`. | The plugin bundles none of them and takes exactly these four. |
| Route props | `ModuleHost` renders one router `<Route>` per plugin route (the route path without its leading slash; `/` is the index route) with `<Component api basePath />`. `basePath` is `/app/<id>`; `api` is `createApiClient('/m/<id>', fetcher)`. Nothing else is passed: no theme, no user. | Every link and request is built from those two. The theme is taken from the page's `data-theme` or the system setting. |
| Route patterns | The path goes to React Router as a pattern, so `*` works. The shell has no catch-all under `/app/<id>`: a path the plugin has no route for **renders nothing**. | Shiori registers `/*`, which redirects to the dashboard (as the standalone app does). `/connect/google` has no nav entry and is routable. |
| Deep link and sign-in | One `BrowserRouter`. Signed out, `App` renders the login page **at the same URL**, with no redirect, so `?code` and `?state` are still there after the sign-in. The host serves `index.html` for any other GET that accepts HTML (not `/hina`, not `/m`) when it serves the shell. | `/app/shiori/connect/google` works as the Google return address (section 5). |
| Fetcher and auth | The shell's fetcher adds `authorization: Bearer ...` and retries once after a refresh on 401. The host's auth provider reads only the `Authorization` header. The refresh cookie is `HttpOnly`, `SameSite=Strict`, path `/hina/auth`, so it is never sent to `/m/...`. | **CSRF on the module's routes does not apply** (a cross-site page cannot add the bearer). The connect `state` is still signed and bound to the user and workspace. |
| Module 4xx and 5xx | A route that writes its own response (`res.status(409).json({ message, code })`) is not touched: the body reaches the browser as written. Only an error a route **throws** goes to the host's handler: one flagged `hinaProblem` with a 4xx status becomes `application/problem+json` (detail cut at 500 characters); anything else becomes a generic 500 "Something went wrong." | Shiori's own `{ message, code }` 4xx pass through untouched. Its thrown `ProblemError`s (identity 401 and 403) become problem+json. A thrown 503 or 502 (the tool answers) becomes a generic 500. |
| Sign-out, user change, theme | The shell gives plugins no sign-out or user-change signal. On sign-out the login page replaces the module, so the plugin unmounts. | `PluginAuth` asks `/me` at every screen mount and clears cached data when the user differs. |
| Page security policy | Helmet's defaults (8.3.1): `default-src 'self'`, `script-src 'self'`, `style-src 'self' https: 'unsafe-inline'`, `font-src 'self' https: data:`, `img-src 'self' data:` plus four fixed hosts (`images.igdb.com`, `shared.akamai.steamstatic.com`, `s4.anilist.co`, `cdn.myanimelist.net`). By the CSP specification a `srcdoc` frame inherits the page's policy (not run in a browser). | Scripts, styles and fonts come from the module's own folder, so they load. Shiori's mail pictures come from any host and cannot be listed, so **hosted Shiori never loads remote images and says so** ("Images are not loaded in Hina."); there is no "Show images" button there. That is guaranteed by Shiori's own frame policy (`img-src data:`), whatever the page policy does; the page policy would also block them if the frame inherits it (not run). Standalone is unchanged. |
| Static files | The folder holding `web.entry` is served at `/m/<id>/_web/`, without sign-in. The shell loads `plugin.js` as a classic script and `plugin.css` as a `<link>` while the module is open, and removes the link on leaving. | `plugin.js`, `plugin.css` and `fonts/` sit together in `Backend/web/dist`; the font addresses are relative to `plugin.css`. Nothing builds that folder (question 1). |
| Layout | A module with layout `full` gets `.content.full { max-width: none; padding: 0 }`; the default area has padding and a 56 rem limit. | Shiori uses `full`. The stand-in copies the shell stylesheet verbatim. |
| Rate limit and body size | One limit for every route: 600 requests a minute per IP. JSON bodies up to 1 MB. | Shiori limits its two AI reply routes itself (section 3). |
| Jobs | The runner is in-process, no Redis: a failed job is retried up to 3 times at once, with no attempt number given to the handler; jobs are lost if the process stops mid-run. `enqueue` starts the handler in the caller's async context (the workspace is not passed explicitly). Schedules run with no workspace. `forEachWorkspace` visits **every** workspace in creation order and **logs and swallows** an error from the callback. Missed schedules run once on wake (`catchUp`). | Shiori keeps `run_jobs` (with its own attempts, heartbeat and reaper), puts `workspaceId` in the payload, and captures and re-throws errors itself (`src/jobs/registerJobs.ts`). |
| Migrations | The lister takes `.sql` files and folders that hold `migration.sql`, in name order. Anything else, such as `migration_lock.toml`, is ignored. | Prisma's folder layout works as is. |
| `untrusted` | The host passes the strings through unchanged into the MCP result (`_meta.hina.untrusted`). It does not parse them. | Paths such as `messages[].subject` are plain labels for the caller. |

---

## 3. Departures from the guide

**Tools.** Six exist: `shiori.list_inbox_summary`, `shiori.search_messages`, `shiori.suggest_reply` (reads, `auto`) and `shiori.create_draft`, `shiori.apply_label`, `shiori.archive_message` (writes, `confirm`, undoable). The guide's part B names seven including **`shiori.delete_message`, which is not built**: Shiori has no delete feature (no route, no UI, no Gmail call). There is no send tool. Each tool has three examples, a closed input schema, and the manifest and the implementation match (C17, C18).
- Tool errors are `ProblemError` 4xx where the person can act (400 bad input, 404 not found, 409 needs reconnect, 422 mailbox cannot save drafts or message has no reply address, 429 over the budget). `suggest_reply` answers **503 `ai_unavailable`** when the AI service is off or slow and **502 `ai_bad_answer`** when it answers nothing usable. The host's error handler honours only 4xx, so **these two reach the caller as a generic 500** (read in the source, section 2; question 3).
- `suggest_reply` has its own budget: 20 calls per 10 minutes per user inside a workspace (`src/module/budget.ts`), over which it answers 429 `rate_limited`.
- `apply_label` and `archive_message` need a message Shiori has already processed in the caller's mailbox. `create_draft` and `suggest_reply` work on any message the mailbox has. `create_draft` undo deletes the draft that step created; if the step only updated an existing draft, undo does nothing, because that draft belonged to the person before.
- `isArchived: false` and `isImportant: false` in `search_messages` mean "no filter".

**AI service by config URL, not `ctx.ai`.** The module reaches the Python service through `AI_SERVICE_URL`. The AI service has no authentication, so that address must stay on localhost. When `AI_SERVICE_URL` is not set, or the service is down:
- Classification runs fail: the job throws `AiUnavailable`, is retried, and after three attempts the run ends `failed` with code `job_failed` (job-status carries no error code). The mailbox is not marked as needing a reconnect.
- Reply suggestions answer 503 `ai_unavailable` (route and tool). Saving a reply draft does not need the AI and still works.
- **Creating or editing a label calls the AI to write the label description.** With no `AI_SERVICE_URL`, or with the service refusing connections, timing out or answering 5xx (or 408 or 429), these two requests answer **503** `{ "message": "The label assistant is not available right now.", "code": "ai_unavailable" }` and write nothing. The label screen then says "The AI is not available right now, so labels cannot be saved yet." (Before the final-review fix wave they answered a generic 500; tests in `labelsAiOff.test.ts` and `e2e/finalReview.spec.ts` now pin the 503.)
- Everything else works: listing and searching messages, archive, labels (list, delete, opt-out), connections, saved drafts, the schedule, the tags.
- The module's `health()` reports `ai: not_configured` when the URL is missing.

**No raw-body routes.** Every route reads JSON only. The largest body is a reply draft, 10000 characters.

**Errors.** The module's own 4xx answer `{ "message", "code"? }` JSON, the shape the existing screens read, not `application/problem+json`. Its routes write those responses themselves, and the host does not touch a response a route has already written (section 2, read in the source). Only errors a route throws reach the host's handler: the module's `ProblemError` for identity (401 `unauthenticated`, 403 `workspace_mismatch`) becomes problem+json, and anything unexpected becomes a generic 500. The kit's C26 passes (its 404 is problem+json, its unauthenticated call is 401).

**Own rate limits.** The guide says no rate limiter inside the router. Two routes call a paid AI service, and the host's only limit is 600 requests per minute per IP (read in the source), so the router carries a sliding-window limit on `POST /api/email/:connectionId/:id/suggest-reply` (20 per 10 minutes) and `POST .../reply-draft` (60 per 10 minutes), counted per `workspaceId/userId`, in memory, per process, on the module's clock. Over the limit: 429 `{ message, code: "rate_limited" }` with `RateLimit`, `RateLimit-Policy` and `Retry-After` headers. The tool budget above is separate. With several instances each would count for itself.

**Standalone and Hina differ here, by design (no `if` on the mode anywhere: grep finds none, and the graph check forbids standalone code in the module):**
- Job events: standalone pushes progress over sockets (Redis pub/sub and socket.io); in Hina the screen polls `job-status` every 5 seconds while a run is live (backing off to 30 seconds on errors).
- Auth: standalone passes the session user to `getAuth`; in Hina `getAuth` is the host's.
- The job runner: standalone uses BullMQ and node-cron behind the same `ctx.jobs` interface (3 attempts, exponential back-off from 5 seconds); Hina uses the host's runner (3 attempts, immediate). The state of every run is in the `run_jobs` table in both modes.
- Standalone changes from before this work: `GET /api/me` is new; `createGmail` has an advisory lock; the standalone connect routes moved to their own files; the run state is read from the database; `npm run dev` needs the renamed environment names (section 5). The existing HTTP-level tests pass unchanged.
- The run machinery in Hina: a heartbeat every 60 seconds, a run limit of 30 minutes (then the run is failed and its mailbox lock released), a once-a-minute tick that reaps runs whose heartbeat is older than 15 minutes (re-delivers up to 3 times, then fails them) and re-delivers runs that were enqueued but never started for 5 minutes.

---

## 4. Schema changes

| Change | Detail |
|---|---|
| Per-workspace unique on connections | The global unique on `(provider, provider_account_id)` is replaced by unique `(workspace_id, provider, provider_account_id)`. Migration `20261222090000_connection_unique_per_workspace`. |
| Advisory lock in `createGmail` | Standalone used the old global unique to stop two accounts connecting one mailbox at the same moment. With the per-workspace index the database no longer refuses that, so `createGmail` takes a transaction-scoped advisory lock on the address, then looks the address up, then inserts. With row-level security off (standalone) the lookup sees every row. Inside Hina it sees only its own workspace, which is the point. A test keeps the 8-concurrent-connect guarantee. |
| `run_jobs` (new) | One row per run of the mail job, in both modes: state (`waiting`, `active`, `completed`, `failed`), attempts, stage, fetched and processed counters, error code, timestamps, and an allow-listed payload. Ids and counters only: never mail text, a token or an address. The newest 50 finished runs per mailbox are kept. Unique `(workspace_id, job_key)`, index starting with `workspace_id`, cascade delete with the connection. Migration `20261223090000_run_jobs`. |
| `reply_drafts` | Already added in phase 3 (`20261221090000_reply_drafts`): ids and an `https` link only, one row per message with a saved draft. |
| `tag_library`, `tag_counts` | **Shared** tables, listed in `database.sharedTables`, no `workspace_id`. **Privacy note:** a tag typed by one person becomes a suggestion for everyone, as in standalone today. Revisit before a Hina with more than one person. The owner approved this in the plan. |
| All other tables | `accounts`, `login_identities`, `verification_tokens`, `connections`, `processed_messages`, `reply_drafts`, `run_jobs`, `labels` and `label_connections` each have `workspace_id uuid not null` and an index that starts with it. Existing `workspace_id` columns needed no change. |

**Migrations** in `Backend/prisma/migrations` (forward-only, one transaction each, unqualified names, no `CONCURRENTLY`; a `migration_lock.toml` sits next to them):

| Name | What it does |
|---|---|
| `20261215110538_init` | The original single-table (`profiles`) schema. |
| `20261219120000_accounts_connections` | Splits `profiles` into accounts, login identities and connections and moves the data (see backfill). Guarded, re-runnable. |
| `20261219130000_auth_pending_hash_and_email` | Sign-up password waits on its verification token; login identities keep the email. |
| `20261221090000_reply_drafts` | Phase 3: the `reply_drafts` table. |
| `20261222090000_connection_unique_per_workspace` | Phase 4: the unique change above. |
| `20261223090000_run_jobs` | Phase 4: the `run_jobs` table and the `RunState` enum. |

**Backfill.** None is needed for this work. Every user table already had a `workspace_id`; the split migration `20261219120000` (before phase 4) generated one per account and copied it to the account's rows.

**Row-level security and foreign keys.** Foreign-key checks are not subject to row-level security, so a write that names a mailbox of another workspace would pass the database. The repositories that insert rows pointing at a connection (`replyDraftRepo.save`, `runJobRepo.create`) first check that the connection belongs to the caller's workspace and throw otherwise. One such leak was found and fixed in `replyDraftRepo.save`. `repos.rls.test.ts` sweeps every repository function as a second workspace against a scratch schema and role that behave like the host's, and checks nothing is read, changed or leaked.

**How it was tested.** Migrations apply to an empty schema and again (kit C11, and `migration.test.ts` applies `run_jobs` three times); `migration.test.ts` also moves a seeded old-shape `profiles` row into the new tables; the row-level-security sweep ran against the Hina scratch Postgres. **Not tested on the owner's real data.** The migrations were applied to the development database only. Applying them to the real data is an owner step; take a `pg_dump` first, because there is no down-migration. Kit C15 (a copy of real data) is skipped. Note from review: replaying the older migration `20261219120000` on its own after the new one would recreate the old global unique index; the host applies each migration once, in order, so it does not.

---

## 5. Needed from the owner / Hina config

**Manifest config keys (7).** The host passes only these through `ctx.config`:

| Key | Required | Secret | Meaning |
|---|---|---|---|
| `CRYPTO_SECRET` | yes | yes | Exactly 32 bytes. Encrypts the stored Gmail tokens. |
| `GOOGLE_CLIENT_ID` | yes | no | Google OAuth client id. |
| `GOOGLE_CLIENT_SECRET` | yes | yes | Google OAuth client secret. |
| `GOOGLE_CONNECT_REDIRECT_URI` | yes | no | Where Google sends the person back after they connect a mailbox. |
| `AI_SERVICE_URL` | no | no | Base URL of the AI service. Localhost only. |
| `AI_REPLY_TIMEOUT_MS` | no | no | How long a reply suggestion waits for the AI service; default 45000. |
| `CONFORMANCE_PROBE` | no | no | Test only. Never set it in a real install: it seeds a fake mailbox for every account. |

**Steps for the owner and for the Hina host:**
1. **Google redirect address.** Register `<Hina origin>/app/shiori/connect/google` in the Google console, on the OAuth client Shiori uses, and set `GOOGLE_CONNECT_REDIRECT_URI` to the same value. The address is the shell page that finishes the connect. By the shell's source the query string survives, also across a sign-in (section 2), but this has not been tried in a browser. The standalone address (`/api/connections/google/callback`) stays registered if standalone is still used.
2. **AI service.** Start it separately and set `AI_SERVICE_URL`, for example a localhost address. It has no authentication: never expose its port. Without it the AI features answer "not available" (section 3). The model key in the AI service's own configuration has not been shown to work (section 6).
3. **A new `CRYPTO_SECRET` for the Hina install** (exactly 32 bytes). Gmail tokens already stored by standalone Shiori are encrypted with the old key and cannot be read with a new one: the person reconnects, or the import (section 7) re-encrypts them.
4. **Generate the Prisma client before mounting.** `Backend/src/generated/` is git-ignored: run `npx prisma generate` in `Backend`.
5. **Build the plugin before mounting.** `npm run build:plugin` in `shiori-frontend` writes `Backend/web/dist/` (git-ignored). Nothing builds it for a deployed host: the host only serves the folder that holds `web.entry` (question 1).
6. **Never set `CONFORMANCE_PROBE` in a real install.** It is only for the kit's fixture.
7. **Old queue entries.** BullMQ jobs that are still in Redis from before this upgrade have no `jobKey`; they are dropped as malformed payloads. Runs that were queued at upgrade time are lost; the person can start them again.

**Standalone `.env` rename (needed to run `npm run dev`).** `startStandalone` now refuses to start and names every missing variable. A `.env` written for the old code needs two renames: `GOOGLE_REDIRECT_URI` becomes `GOOGLE_LOGIN_REDIRECT_URI`, and `GMAIL_REDIRECT_URI` becomes `GOOGLE_CONNECT_REDIRECT_URI`. Required in every case: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_LOGIN_REDIRECT_URI`, `GOOGLE_CONNECT_REDIRECT_URI`, `CRYPTO_SECRET` (32 bytes) and `DATABASE_URL`; in production also `SESSION_SECRET` and `FRONTEND_URL`. `Backend/.env.example` has the current names. `REDIS_URL` is optional (default `redis://127.0.0.1:6379`).

---

## 6. Not verified

Nothing below was run; each is a risk until someone does. The Hina shell and host were **read, not run** (section 2, "Verified from the shell and host source").

**Real systems**
- **The real Hina shell in a browser.** The plugin was tested against a stand-in that copies the shell's stylesheet, grid, route handling and `HinaShared`. Not run: the plugin loaded by the real shell; the deep link across a real sign-in with an expired session; the rail and top bar staying in place in the real layout; the page-security policy applied to the message frame in a real browser.
- **Real Gmail:** connecting, processing, labels written, the draft appearing in Gmail, a real revoked grant. Everything here ran against fakes and stubs.
- **Real Google OAuth in Hina mode** (the link and complete flow, the consent screen and the return).
- **Real BullMQ and Redis** for standalone: covered only with fakes. No real `npm run dev` boot was done with the owner's environment, because the owner's `.env` still has the old names.
- **A real AI model.** The key in the AI service's configuration got `model_not_found` for `gpt-5-nano` and `gpt-5-mini`. The AI service and the backend tests use fakes.
- **The host's job runner running Shiori's jobs:** the source was read (section 2); retries of a throwing handler, `enqueue` inside `forEachWorkspace` and catch-up after sleep were not run with Shiori.
- **The one-time import** (not built, section 7).
- **Migrations on the owner's real data** (section 4).

**Known limits**
- A run abandoned at the 30-minute limit that settles much later can release the connection lock of a newer run on the same mailbox. A real fix needs a run id on the lock. The effect is a possible overlapping run, which the already-processed filter tolerates.
- Scheduled (timer-started) runs are not in `job-status`; the screen polls the connection list instead. A scheduled run that starts while a page is open is noticed only on the next read.
- Keyboard scrolling behind an open dialog is not prevented in the hosted plugin (the mouse wheel and touch are).
- The plugin's dialogs and bar have `z-index` 50 and 30 inside the host's stacking context: a host overlay above 50 paints over a Shiori dialog.
- `@keyframes spin` (and the `@property --tw-*` rules) are global names in the document.
- `GET /api/me` returns `email: null` for a Hina user, and the display name is empty too (nothing in the host's identity supplies one), so the user chip in the top bar is not shown.
- The plugin calls `/me` once per screen mount, because the shell gives no sign-out or user-change signal; each screen shows a short loading state first.
- Hosted Shiori shows no remote pictures in a message: its own frame policy allows only `data:` images, and the page's security policy could not list every sender's host (by the CSP specification, not run in a browser); it says so in the message.
- A stale in-flight `job-status` poll that lands after a socket `job-complete` can restart the progress bar from the server's counts for one tick in standalone. Cosmetic: the next poll fixes it.
- Daily schedules are read on a fixed IST clock (`shouldRun`; existing behaviour) and `dailyInterval` is ignored.
- Gmail quotas are per Google project, not per workspace.
- Reply limits and the tool budget are per process and in memory.
- The plugin's bundled axios adds one inert `message` listener to `window` at load (a second after a hot reload).

---

## 7. NOT built

By the guide's own wording these are for later. Also not built:
- Not an item of "later": **Stage D, "Sign in with Hina" in standalone, is built** (off unless `HINA_URL`, `HINA_CLIENT_ID` and `HINA_REDIRECT_URI` are all set; see `Backend/README.md`). Tested against a fake only; it needs the owner to register the client with the Hina host before it works for real.
- **Phase 2:** Microsoft mail and the chat platforms are parked, not built.
- **Launcher integration** (`packages/local-launch`): Shiori has no code for it. Module code never asks whether it runs inside Hina.
- **The `.hinapkg` package.** Notes for later: `googleapis` is large; `bullmq`, `socket.io`, `node-cron` and `ioredis` must stay out of the package's production dependencies, except `bullmq` for `UnrecoverableError`, or that one error becomes a local class.
- **The import engine.** Design only: one transaction; a dry run; the source is read-only; it refuses a second run and a non-empty target; it maps rows to the `userId` and `workspaceId` Hina passes. (The module already refuses an account row whose workspace differs from the host's, with 403 `workspace_mismatch`, so the import must set the host's workspace.) **Recommendation: re-encrypt the Gmail tokens with the new key during the import.** That needs the old `CRYPTO_SECRET`, supplied by the person at import time; otherwise the person reconnects every mailbox.
- **Screens' remote hosts.** Shiori's own assets (fonts, scripts, styles) are all served from the module's own folder; no remote host. The one exception is the message viewer's sandboxed frame in **standalone**, which loads any `https` image, and only after the person presses "Show images". Hosted, no remote image is loaded: Shiori's own frame policy allows only `data:` images, and the host's page policy allows four fixed hosts only (it would block the rest if the frame inherits it, by the CSP specification; not run). The OFL licence texts of the two bundled fonts are not copied into `web/dist` (question 1).
- **Delete.** There is no `shiori.delete_message` (section 3).

---

## 8. Questions for Hina

Only what the source does not answer. What the source did answer is in section 2, "Verified from the shell and host source". Each question names the Shiori file it affects.

1. **Who builds `web/dist`** for a deployed host? The host only serves the folder that holds `web.entry`; nothing builds it. Where should the OFL licence texts of the bundled fonts live? (`shiori-frontend/vite.plugin.config.ts`)
2. **Per-module image policy.** The page policy allows `img-src` for four fixed hosts, so, if the frame inherits the page policy (by the CSP specification; not run), hosted Shiori could not show pictures in email even with its own policy opened (they come from any host). Could the host let a module declare an image policy in its manifest (for example `https:` images inside a sandboxed frame), or is the answer "no remote images in Hina"? (`shiori-frontend/src/features/email/components/EmailDrawer.tsx`)
3. **503 and 502 from tools.** `shiori.suggest_reply` answers 503 `ai_unavailable` and 502 `ai_bad_answer`; the host turns them into a generic 500. Is there a convention for "temporarily unavailable" that reaches the caller, or should the module use a 4xx? (`src/module/tools/common.ts`)
4. **Rate limiting.** The host's only limit is 600 requests a minute per IP. Will it offer a per-user or per-route limit, so the module does not need its own for the two AI reply routes? (`src/module/replyLimits.ts`, `src/module/budget.ts`)
5. **A name and an email for the person.** `getAuth` gives only `userId`, `workspaceId` and `roles`, so `Account.displayName` stays empty and `GET /api/me` returns neither; the top-bar chip is hidden. Can the host give modules a display name? (`src/module/auth.ts`)
6. **Shell signals.** Could the shell tell plugins about a sign-out or a change of user, and pass a theme prop? Today the plugin asks `/me` at every screen mount and reads the theme from the page. (`shiori-frontend/src/plugin/PluginAuth.tsx`, `ShioriPlugin.tsx`)
7. **`ctx.jobs` gaps.** A handler gets no attempt number, and there is no priority, dedupe key, cancel or status. Are any planned? Shiori counts attempts and keeps state in `run_jobs`. (`src/jobs/registerJobs.ts`, `src/repositories/runJobRepo.ts`, `src/queue/runJobsQueue.ts`)
8. **`forEachWorkspace` swallows callback errors.** Is that intended, or will there be a way to learn that a workspace failed? Shiori captures and re-throws itself. (`src/jobs/registerJobs.ts`, `runProcessJob`)
9. **`@hina/contract` is not published**, so `src/module/contract.ts` is a copy (dated 2026-12-20). Where should the types come from?
10. **`untrusted` paths.** The host passes the strings through unparsed. Does the brain expect a particular path format? Shiori uses `messages[].subject`. (`src/module/tools/inbox.ts`, `src/module/tools/reply.ts`)
11. **Rate limits on `POST /api/connections/google/link` and `/complete`.** The module has none; only the host's 600 a minute per IP applies. A valid `state` can be replayed within its 10 minutes (it is a stateless signed value bound to the user and workspace; the Google code is single-use, so a replay ends in `google_failed`). Is that acceptable? (`src/controllers/connectLinkController.ts`, `src/services/connectLink.ts`)
12. **One inert listener.** The bundled axios adds one `message` listener to `window` when the plugin loads, and a second after a hot reload. It reacts only to its own random value. Is that acceptable for C32? (`shiori-frontend/src/plugin/plugin-entry.ts`)
