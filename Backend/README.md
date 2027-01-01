# Shiori backend

Node.js + Express 5 + TypeScript. Data lives in Postgres through Prisma 7; Redis backs the BullMQ queue and the socket.io pub/sub.

## Requirements
- Node 20+ and npm
- Redis on `127.0.0.1:6379`
- Postgres (local Prisma Postgres is the easiest, see below)
- The Python AI service from `../AI-Services` running at `AI_SERVICE_URL`

## Setup
1. `npm install`
2. Copy `.env.example` to `.env` and fill in the Google OAuth values and the two secrets.
3. Start a local database: `npx prisma dev --name shiori` (runs detached; stop it with `npx prisma dev stop shiori`). Put the URL it prints in `DATABASE_URL`, with `&schema=shiori` on the end.
4. `npx prisma migrate dev` to create the tables, then `npx prisma generate` if the client is missing (`src/generated/` is not committed).
5. `npm run dev`

## Scripts
- `npm run dev`: start with ts-node-dev
- `npm test`: repo smoke tests (Node test runner). They run against the database in `DATABASE_URL` and only touch rows they create.
- `npm run db:migrate`: `prisma migrate dev`
- `npm run db:generate`: `prisma generate`

## Data model
Defined in `prisma/schema.prisma`, all ids are UUIDs. Every table carries a `workspace_id` (generated per account; inside Hina it is the Hina workspace).
- `accounts`: the person (display name, plan, `workspace_id`)
- `login_identities`: how an account signs in. `kind` is `password` (email, scrypt hash, set once the email is verified) or `google`; unique per kind and subject
- `verification_tokens`: hashed email-confirmation tokens (24 hours), each holding the password submitted with its sign-up
- `connections`: one mailbox per row (Gmail now): encrypted tokens, status (`active` / `needs_reconnect`), the schedule fields and the run state. A mailbox belongs to one account only
- `processed_messages`: one row per classified message, unique per connection and external message id
- `labels`: the account's label definitions with tags, stored lowercase, unique per account and name
- `label_connections`: per-connection opt-out of a label (no row means the label applies)
- `reply_drafts`: one row per message that has a saved reply draft: ids and a link only (see Reply suggestions)
- `tag_library` and `tag_counts`: tag suggestions per label name, each account's own

## Layout
`src/routes` -> `controllers` -> `services` -> `repositories` (all Prisma calls) -> `src/db/prisma.ts`.
`src/queue`, `src/jobs` and `src/cron` hold the email processing and the scheduler tick; BullMQ, node-cron and the sockets live in `src/standalone/` (see Hina module below).

## Notes
- The scheduler uses an atomic `updateMany` on `isRunning` as its run lock; keep that pattern if you change it.
- Unknown email `type` or `action` values from the AI fall back to `primary` and `info`.
- Sessions are in memory, so everyone is signed out when the server restarts.

## Accounts and connections
- An **account** is the person. They sign in with email + password (verification link; printed to the server console until an email sender is configured) or with Google (identity scopes only).
- A **connection** is one mailbox (Gmail now) connected to an account: `GET /api/connections/google/start` begins the Gmail grant, which is separate from sign-in. An account can hold any number of connections; each has its own schedule and run state.
- Env: `FRONTEND_URL`, `BACKEND_URL`, `GOOGLE_LOGIN_REDIRECT_URI` and `GOOGLE_CONNECT_REDIRECT_URI` (both must be registered on the Google OAuth client), see `.env.example`.
- Every route that takes a `connectionId` returns the same 404 for someone else's mailbox as for one that does not exist.
- Tests run serially (`--test-concurrency=1`) because they share one Postgres; Redis is not needed (queue, worker and pub/sub are injected as fakes). `npm run typecheck` and `npm test` are what CI runs.

## Reply suggestions
In the message drawer a person presses "Suggest reply", reads an AI-written plain-text reply, edits it, and can save it as a draft in the same Gmail mailbox. **Nothing is ever sent**: there is no send route, no `gmail.send` scope and no call to `messages.send` or `drafts.send` (tests: `reply.test.ts` and `gmailNoSend.test.ts`). Note that the `gmail.modify` scope alone does not prevent sending; the absence of send code does. No mailbox has to reconnect for this.

Two steps, two routes (both under `/api/email/:connectionId/:id/`, both need a session, a foreign or unknown connection or message is the same 404 as everywhere):
- `POST suggest-reply` with `{ "tone"?: "neutral" | "friendly" | "formal" | "brief" }` (default `neutral`, anything else is 400) returns `{ suggestion: { subject, body }, canDraft }`. It fetches the message through the connection's provider, sends one size-capped email to the AI service and returns the text. Nothing is stored.
- `POST reply-draft` with `{ "body": string }` (1 to 10000 characters after trim) saves the person's, possibly edited, text as a reply draft in the original's thread and returns `{ draft: { savedIn, savedAt, openUrl, to, updated } }`. It never calls the AI. A second save for the same message updates the same Gmail draft instead of making another (and replaces what was edited in Gmail's own editor). If the draft was sent or deleted in Gmail, a new one is made.
- `GET /api/email/:connectionId/:id` also returns `canDraft` and `replyDraft` (`{ savedIn, savedAt, openUrl } | null`).
- Errors are `{ message, code }`: 400 `bad_request`, 409 `needs_reconnect`, 422 `draft_not_supported` or `no_reply_address`, 429 `rate_limited`, 502 `ai_bad_answer` (the model answered nothing usable), 503 `ai_unavailable` (the AI service is down, slow or answered 5xx), 404 for a message the mailbox does not have (also one deleted in the mailbox), 413 when the request body is too large, and a generic 500 `{ "message": "Something went wrong" }` for anything unexpected (an AI answer the backend rejects, a database or mailbox failure). Error bodies never hold email text.

**Limits.** To the AI: subject 300 characters, sender 200, body 6000 characters of plain text (HTML is stripped, invisible and control characters are removed, a cut body ends with `[...truncated]`), one email per call. From the AI: reply body 4000 characters. Rate limits per account, per 10 minutes: 20 suggestions and 60 draft saves (`429` with `draft-7` headers; `createApp({ rateLimit: false })` turns them off in tests). The wait for the AI service is `AI_REPLY_TIMEOUT_MS` (default 45000); if the browser disconnects, the request to the AI service is aborted.

**Privacy.** The email text goes to the AI service only when the person presses the button. With `AI_PROVIDER=openai` the email text is sent to OpenAI; with `ollama` it stays on your machine. It is not cached, not stored and not logged by the backend (error logs hold class names and statuses, never a subject, body, address or model text). The AI service writes only token counts and lengths to its usage report. What is stored is the draft itself, in the person's own Gmail, plus one `reply_drafts` row per message: `workspace_id`, `connection_id`, the external message id, the provider's draft id and the `openUrl` link (kept only when it starts with `https://`). No subject, address or text. Rows are deleted with their connection.

**Caveats.**
- The save queue (one save at a time per message) and the rate limiter are per process, like the login limiter. With two backend instances, two simultaneous saves for one message could create two Gmail drafts. If the provider call succeeds but saving the `reply_drafts` row then fails, the draft exists in Gmail without a row and the next save makes a duplicate.
- The draft is addressed to the first address of `Reply-To`, else `From`; there is no `Cc`, no quoted original, and Gmail's default sender is used (no "send as" alias choice).
- The AI service has no authentication; see below.
- Not verified in CI: real Gmail drafts (the tests use a stubbed Gmail client and stubbed providers), a real model (the AI service and the backend tests use fakes, so that the model follows the rules, replies in the email's language and ignores instructions hidden in an email is not proven) and the draft link format (`https://mail.google.com/mail/?authuser=<address>#drafts?compose=<draft message id>`) opening the right draft.

**Trying it.** Start the AI service (it reads `AI-Services/.env`, copy `AI-Services/.env.example`), then the backend, and open a message:
- `AI_PROVIDER=ollama` (default): needs Ollama running locally, with `OLLAMA_URL` set to the `/api/generate` URL (for example `http://localhost:11434/api/generate`) and `OLLAMA_MODEL_FAST` to a model you have pulled. Keep the `OPENAI_API_KEY=` line in `AI-Services/.env` (it may stay empty): the OpenAI client is built when the service starts, and the service will not start without that line.
- `AI_PROVIDER=openai`: set `OPENAI_API_KEY`; `OPENAI_MODEL` defaults to `gpt-5.4-nano`. The reply path sends `max_completion_tokens` and no temperature, since that is a reasoning model.
- There is no NVIDIA or other base-URL setting; only these two providers exist.
- Run it on localhost only: `cd AI-Services && venv\Scripts\activate && uvicorn app.main:app --host 127.0.0.1` (`start-dev.bat` does this). **The AI service has no authentication of its own.** Anyone who can reach its port can use your model key and send it text, so never bind it to `0.0.0.0` or put it behind a public address.
- If the service is not running, the drawer shows "The reply assistant is not available right now." with Try again.

## Configuration
`npm run dev` / `startStandalone` refuses to start and names every missing variable: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_LOGIN_REDIRECT_URI`, `GOOGLE_CONNECT_REDIRECT_URI`, `CRYPTO_SECRET` (exactly 32 bytes) and `DATABASE_URL`; in production also `SESSION_SECRET` and `FRONTEND_URL`. The old `GOOGLE_REDIRECT_URI` / `GMAIL_REDIRECT_URI` were renamed to `GOOGLE_LOGIN_REDIRECT_URI` / `GOOGLE_CONNECT_REDIRECT_URI`.
- `TRUST_PROXY`: number of reverse proxies in front of the app (for example `1`). Unset means none. See below.
- `AI_SERVICE_URL`: where the AI service listens. Optional: without it the app starts and the AI features answer "not available". `AI_REPLY_TIMEOUT_MS`: how long a reply suggestion waits for it, default `45000`.
- `SMTP_HOST`, `MAIL_FROM`: **NOT IMPLEMENTED.** Password sign-up works only in development (the link is printed to the server console); outside development only Google sign-in works.

## Not ready for production
- Sessions are kept in memory (`express-session` default store): a restart signs everyone out and a second instance would not share them.
- Behind a TLS-terminating proxy, set `TRUST_PROXY=1`. The session cookie is `Secure` in production, and without it the app does not believe `X-Forwarded-Proto: https`, so no session cookie is sent and nobody can sign in.
- SMTP is not implemented (see above): no confirmation email can be sent outside development.
- The daily schedule is read on a UTC+05:30 clock (IST), and `dailyInterval` is ignored: a daily run happens every day.
- There is no down-migration. To roll back, take a `pg_dump` before deploying and restore it.
- Redis defaults to `redis://127.0.0.1:6379`; set `REDIS_URL` to change it.
- The reply-draft save queue and the rate limiters live in the memory of one process; a second instance does not share them (see Reply suggestions).
- The AI service has no authentication and must stay on localhost.

## Sign in with Hina (optional, standalone only)

Off unless all three are set (a partial set stops the server at startup, naming the missing keys):

| Variable | Value |
|---|---|
| `HINA_URL` | Hina's public address, e.g. `http://localhost:4000` (https, or http on loopback) |
| `HINA_CLIENT_ID` | `shiori-web` |
| `HINA_REDIRECT_URI` | `http://localhost:3000/api/auth/hina/callback` (https, or http on loopback) |

The Hina owner registers that client id and the exact redirect URI in `HINA_OAUTH_CLIENTS`. Run `npx prisma migrate deploy` once.

- A person is matched by Hina user id only, never by email. A Hina user Shiori does not know gets no account until they choose "Create a new account". An existing account is attached from Settings, "Link Hina account", and can be unlinked there while it has another way to sign in.
- Hina's tokens are used once to learn who the person is, then revoked and dropped. The Shiori session works as for any other sign-in.
- `src/standalone/hinaAuth.ts` is a copy of Hina's `packages/standalone-auth`; compare again when Hina changes it. It needs `jose` 6, which needs Node 22.12 or newer.
- Tested against a fake that follows contract section 7 (`src/__tests__/helpers/fakeHina.ts`), **not against a real Hina**.

## Hina module
Shiori mounts into Hina as a module and still runs on its own from the same code. The full report (kit output, departures, schema changes, what is not verified, questions for Hina) is [../Docs/hina-conformance.md](../Docs/hina-conformance.md).
- `hina.module.json`: the manifest (id `shiori`, schema `shiori`, six tools, seven config keys, the `web` plugin). `hina.conformance.json`: the fixture the kit uses.
- `src/hina.ts`: the entry the host loads; it re-exports `createModule` from `src/module/createModule.ts`. Everything it reaches gets its settings, logger, clock, database, auth and jobs from the `ctx` it is given.
- `src/module/*`: the module itself: `settings.ts` (config keys), `auth.ts` (identity from `ctx.auth.getAuth`), `router.ts` (the routes, no middleware of its own), `tools/` (the six tools), `budget.ts` and `replyLimits.ts` (AI reply limits), `db.ts` and `noBatching.ts` (Prisma on the host's pool), `contract.ts` (a copy of the Hina types), `probe.ts` (test-only fake mailbox, switched on by `CONFORMANCE_PROBE`, never in a real run).
- `src/standalone.ts` and `src/standalone/*`: the standalone shell. `startStandalone()` reads the environment, builds a `ctx` (own pool, BullMQ and node-cron behind `ctx.jobs`, sockets), calls the same `createModule` and mounts its router behind the session login. `src/server.ts` only calls it. The old `src/db/prisma.ts` client is no longer used by the running server.
- `npm run check:module`: fails if anything reachable from `src/hina.ts` reads `process.env`, uses `console`, or imports sessions, sockets, Redis, cron, dotenv or standalone code (`bullmq` only for `UnrecoverableError`). CI runs it.
- Run the conformance kit (needs the Hina repo and its scratch Postgres on port 55432, started with `dev-db.ps1 start` there): from the Hina repo, `corepack pnpm --filter @hina/conformance check <path to this repo>\Backend`. It is not a CI job.
- Tests: `npm test`. Set `SHIORI_RLS_ADMIN_URL` (a Postgres superuser URL, for example the Hina scratch database) so the row-level-security suites run; without it they are skipped with a printed reason.
- Build the plugin screens (the host serves `Backend/web/dist`, which is git-ignored): in `shiori-frontend`, `npm run build:plugin`, then `npm run check:plugin`. Before mounting also run `npx prisma generate` here (`src/generated/` is not committed).
- Package for an installed Hina (Windows x64, Node 24; `npm ci` here and in `shiori-frontend` first): `npm run package:module` writes `dist/hinapkg` (compiled `src`, manifest, migrations, built plugin, font licences, production `node_modules`; `npm run package:module -- <folder>` for another place). Then `hina module pack dist/hinapkg <out>` with Hina's CLI. See `E:\Hina\docs\module-package.md`.
- Inside Hina nothing has to be filled in. Shiori makes its own encryption secret (`keys/crypto-secret` in its Hina files folder: back that folder up with the database), takes the redirect address from the browser (`<Hina origin>/app/shiori/connect/google`), and asks for the Google app on its own Settings screen: upload the JSON file Google gives for a "Web application" client. The first account to upload it is the only one that can replace or remove it, so upload before turning sign-ups on. To hand that over (the wrong account uploaded, or it was deleted), delete `keys/google-app.json` in the files folder, restart Hina and upload again; mailboxes need reconnecting if the new file is another Google client. `CRYPTO_SECRET`, `GOOGLE_CLIENT_ID` with `GOOGLE_CLIENT_SECRET`, and `GOOGLE_CONNECT_REDIRECT_URI` still work as optional overrides, and win when set. `AI_SERVICE_URL` and `AI_REPLY_TIMEOUT_MS` are optional.
