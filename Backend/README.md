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
Defined in `prisma/schema.prisma`, all ids are UUIDs. Every user-owned table carries a `workspace_id` (generated per account, the future Hina workspace); only the shared tag catalog does not.
- `accounts`: the person (display name, plan, `workspace_id`)
- `login_identities`: how an account signs in. `kind` is `password` (email, scrypt hash, set once the email is verified) or `google`; unique per kind and subject
- `verification_tokens`: hashed email-confirmation tokens (24 hours), each holding the password submitted with its sign-up
- `connections`: one mailbox per row (Gmail now): encrypted tokens, status (`active` / `needs_reconnect`), the schedule fields and the run state. A mailbox belongs to one account only
- `processed_messages`: one row per classified message, unique per connection and external message id
- `labels`: the account's label definitions with tags, stored lowercase, unique per account and name
- `label_connections`: per-connection opt-out of a label (no row means the label applies)
- `tag_library` and `tag_counts`: shared tag suggestions per keyword

## Layout
`src/routes` -> `controllers` -> `services` -> `repositories` (all Prisma calls) -> `src/db/prisma.ts`.
`src/queue`, `src/jobs` and `src/cron` hold the email processing, the BullMQ worker and the scheduler.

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

## Configuration
`npm run dev` / `startServer` refuses to start and names every missing variable: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_LOGIN_REDIRECT_URI`, `GOOGLE_CONNECT_REDIRECT_URI`, `CRYPTO_SECRET` (exactly 32 bytes) and `DATABASE_URL`; in production also `SESSION_SECRET` and `FRONTEND_URL`. The old `GOOGLE_REDIRECT_URI` / `GMAIL_REDIRECT_URI` were renamed to `GOOGLE_LOGIN_REDIRECT_URI` / `GOOGLE_CONNECT_REDIRECT_URI`.
- `TRUST_PROXY`: number of reverse proxies in front of the app (for example `1`). Unset means none. See below.
- `SMTP_HOST`, `MAIL_FROM`: **NOT IMPLEMENTED.** Password sign-up works only in development (the link is printed to the server console); outside development only Google sign-in works.

## Not ready for production
- Sessions are kept in memory (`express-session` default store): a restart signs everyone out and a second instance would not share them.
- Behind a TLS-terminating proxy, set `TRUST_PROXY=1`. The session cookie is `Secure` in production, and without it the app does not believe `X-Forwarded-Proto: https`, so no session cookie is sent and nobody can sign in.
- SMTP is not implemented (see above): no confirmation email can be sent outside development.
- The daily schedule is read on a UTC+05:30 clock (IST), and `dailyInterval` is ignored: a daily run happens every day.
- There is no down-migration. To roll back, take a `pg_dump` before deploying and restore it.
- The Redis host and port (`127.0.0.1:6379`) are hard-coded.
