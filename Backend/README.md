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
Defined in `prisma/schema.prisma`, all ids are UUIDs.
- `profiles`: the signed-in Google account, encrypted Gmail tokens, plan and the schedule settings
- `processed_emails`: one row per classified email, unique per user and Gmail message id
- `labels`: user-defined labels with tags, unique per user and name
- `tag_library` and `tag_counts`: shared tag suggestions per keyword

Every user-owned table also carries a `workspaceId` (default `"default"`) for Hina's workspace scoping later.

## Layout
`src/routes` -> `controllers` -> `services` -> `repositories` (all Prisma calls) -> `src/db/prisma.ts`.
`src/queue`, `src/jobs` and `src/cron` hold the email processing, the BullMQ worker and the scheduler.

## Notes
- The scheduler uses an atomic `updateMany` on `isRunning` as its run lock; keep that pattern if you change it.
- Unknown email `type` or `action` values from the AI fall back to `primary` and `info`.
- Sessions are in memory, so everyone is signed out when the server restarts.
