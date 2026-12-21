# Shiori

Gmail automation: sign in with email and password or with Google, connect one or more Gmail mailboxes, classify their email with an AI service, then label and archive it, with live progress over WebSockets.

Password accounts need a confirmation link by email, and no email sender exists yet: in development the link is printed to the backend console, and outside development only Google sign-in works. See "Not ready for production" in [Backend/README.md](Backend/README.md).

- `Backend/`: Express + TypeScript API on Postgres (Prisma) and Redis. Setup and details in [Backend/README.md](Backend/README.md).
- `shiori-frontend/`: React + Vite app. `npm install && npm run dev` (copy `shiori-frontend/.env.example` to `shiori-frontend/.env` first: it holds `VITE_API_BASE_URL` and `VITE_SOCKET_URL`).
- `AI-Services/`: Python FastAPI service that classifies email and writes reply suggestions.
- `start-dev.bat` starts all three on Windows.

**Reply suggestions.** In the message drawer, "Suggest reply" asks the AI service for a plain-text reply to that one email; the person reads and edits it, and can copy it or save it as a draft in the same Gmail mailbox. Nothing is ever sent, and the email text is sent only on that click and is not stored or logged. With `AI_PROVIDER=openai` the email text is sent to OpenAI; with `ollama` it stays on your machine. How it works, its limits and caveats are in [Backend/README.md](Backend/README.md#reply-suggestions).

**AI service settings.** The AI service reads `AI-Services/.env` (copy `AI-Services/.env.example`; the file is git-ignored):
- `AI_PROVIDER`: `ollama` (default) or `openai`. These are the only two providers; there is no NVIDIA or other base-URL setting.
- `OPENAI_API_KEY` and `OPENAI_MODEL` (default `gpt-5-mini`) for `openai`.
- `OLLAMA_URL` (the full `/api/generate` URL, for example `http://localhost:11434/api/generate`) and `OLLAMA_MODEL_FAST` for `ollama`.

The AI service has **no authentication**. Run it on localhost only (`uvicorn app.main:app --host 127.0.0.1`, which `start-dev.bat` does) and never expose its port. Its tests run with `cd AI-Services && python -I -m unittest discover -s tests` (no real key, no model: the tests set a dummy key themselves) and in CI as the `ai-service` job.

Needs Redis and Postgres running locally. The database moved from MongoDB to Postgres on 2026-12-15; there is no data migration, since the old database held development data only.

## Hina

Shiori also runs as a Hina module. What was built, the conformance kit output, what is not verified and the questions for Hina are in [Docs/hina-conformance.md](Docs/hina-conformance.md). How the module is laid out and run is in [Backend/README.md](Backend/README.md#hina-module).
