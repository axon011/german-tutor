# Deutsch-Tutor

An AI German tutor that **remembers every mistake you make and builds your curriculum out of them**.

Duolingo teaches everyone the same German; ChatGPT forgets your mistakes. This app logs every error you make in real conversation, turns them into drills, and tells you what to practice next.

[![CI](https://github.com/axon011/german-tutor/actions/workflows/ci.yml/badge.svg)](https://github.com/axon011/german-tutor/actions/workflows/ci.yml)

**Live:** [tutor.aravindpradee.me](https://tutor.aravindpradee.me) · **Stack:** Next.js (App Router) · TypeScript · Tailwind · SSE streaming · Zod · Drizzle + Neon Postgres · Auth.js · **LLM:** Groq (openai/gpt-oss-120b)

## What it does

| Tab | Feature |
|---|---|
| **Learn** | 44 guided CEFR lessons (A1→B2: 20 at A1, 8 each at A2–B2). Each opens a study sheet — goals, core words with der/die/das colour-coding, ready-made phrases, the linked grammar rules, a model dialogue and a 3-question quick check — then a live conversation where the tutor steers to the topic. |
| **Chat** | Streaming German conversation adapted to your level (A1–B2). At A1 and A2 every reply comes with a full English translation, and A1 accepts English input. Errors are *recast* naturally, never lectured. |
| **Practice** | Drills built from **your own past mistakes**: rewrite your wrong sentences; deterministic checking against the stored correction — zero LLM cost. |
| **Progress** | A rule-based recommender ("Practice today") ranks your error types by frequency × recency-decay (7-day half-life) and picks your focus. Stats, per-type breakdown, 14-day activity strip. |
| **Grammar** | A 40-rule visual reference (A1→B2): typographic glyph cards ("der die das", "V2", "…, weil"), English explanations, correct declension tables — and every rule launches a focused practice conversation. |

## Architecture

```mermaid
flowchart LR
    subgraph client [Browser]
        UI[5-tab app shell] --> chat[Chat / SSE consumer]
        UI --> local[(localStorage:\nerror log · lesson progress)]
    end

    chat -- "POST /api/chat (messages, level, lessonId)" --> guard
    chat -- "POST /api/correct (message, level)" --> guard

    subgraph server [Next.js server]
        guard[lib/guard\nidentity · limits · input rules] --> route[/api/chat/]
        guard --> corr[/api/correct/]
        guard <--> pg[(Postgres:\nrate counters · daily usage · audit log)]
        route --> seam{{LLMProvider seam}}
        corr --> corrector[Corrector agent\nZod-validated JSON]
        corrector --> seam
        curriculum[(curriculum.ts\ngrammar.ts\nstatic, server-side)] --> route
    end

    seam -- local dev --> cc[ClaudeCodeProvider\npersistent CLI session]
    seam -- deployed --> groq[GroqProvider\nHTTPS SSE]
    seam -- optional --> gw[GatewayProvider\nGroq via llm-gateway]
```

Design decisions worth reading the code for:

- **The provider seam** (`lib/llm/provider.ts`): every model call goes through one `streamChat` interface. Local dev spawns the Claude Code CLI; the deployment streams from Groq (gpt-oss-120b) over HTTPS. `LLM_PROVIDER=gateway` sends the same calls through [llm-gateway](https://github.com/axon011/llm-gateway), which traces and prices each one; a Gemini provider is kept as a fallback. Swapping providers is one env var.
- **Persistent CLI session** (`lib/llm/claude-code.ts`): instead of paying ~2 s of CLI bootstrap per message, one long-lived process serves the whole conversation over `stream-json` stdin/stdout. Warm-turn time-to-first-token: **under 1 second**. The file documents every Windows/CLI trap found on the way.
- **Two agents per turn, never blocking**: the conversation reply streams immediately; a parallel Corrector (stronger model — wrong grammar explanations are poison) annotates the message 1–2 s later with exact-substring error spans.
- **The recommender is a formula, not an LLM**: `weight = 2^(-age_days / 7)` (a 7-day half-life) summed per error type. Explainable, free, and tested (`lib/error-log.test.ts`).
- **The paid LLM routes are protected** (`lib/guard`): every request needs a session or a signed http-only guest cookie; Postgres-backed per-IP and per-identity rate limits, a daily token budget per identity and a global daily spend cap; byte-capped bodies; the conversation is rebuilt server-side from a bounded, validated window; the upstream call is aborted when the client disconnects or times out; one audit row per call with no message text. Walkthrough: [docs/LEARNING.md](docs/LEARNING.md#protecting-the-llm-routes).
- **Lesson prompts never cross the wire**: the client sends a lesson *id*; the German steering instruction is resolved server-side.

## Accounts & sync

Login is optional. Guests keep everything in the browser (localStorage), exactly as before.

- **GitHub login** via Auth.js v5. Sessions are JWT cookies, so a signed-in request costs no database round-trip. Users and linked accounts are stored through the Drizzle adapter.
- **Postgres on Neon, through Drizzle.** Errors, lesson progress and review cards live in `error_records`, `lesson_progress` and `srs_cards` (`lib/db/schema.ts`). Every `/api/me/*` route checks the session, validates its body with Zod (with size caps) and scopes each query to the session's user. Rows per learner are capped, and SM-2 reviews use compare-and-set because neon-http has no transactions.
- **Delete my data.** The account menu's "Delete my data" calls `DELETE /api/me`, which removes the account and every row that belongs to it.
- **One store interface, two backends.** `lib/store` defines `ProgressStore`. `LocalStore` wraps localStorage; `RemoteStore` calls `/api/me/*`. The app picks one when the session resolves, and every view reads through it, so no component knows which one it has.
- **SM-2 review.** Each distinct drillable mistake becomes a spaced-repetition card (`lib/srs.ts`, `lib/srs-cards.ts`). The same derivation rule runs in the browser and on the server.
- **First sign-in import.** If the browser already has guest history, a banner offers to copy it into the account once. The import is idempotent, so running it twice never duplicates rows.

**Audio (beta).** The German in each lesson (words with their article, phrases, dialogue lines) is pre-generated with Piper's `thorsten` voice by `npm run audio:build` and served as content-hashed mp3s from `public/audio`. If a clip is missing the browser's own speech synthesis steps in. Playback buttons, "Play dialogue" and the listening drill are shown to beta accounts only.

If `AUTH_SECRET`, `AUTH_GITHUB_ID`, `AUTH_GITHUB_SECRET` or `DATABASE_URL` is missing, the sign-in button is not rendered and the app runs guest-only.

## Run it locally

```bash
npm install
npm run dev            # needs the claude CLI authenticated (local provider)
# or with Groq, as deployed:
LLM_PROVIDER=groq GROQ_API_KEY=... npm run dev
npm test               # unit + route tests (fake provider, no network)
npm run lint && npm run typecheck
npm run test:llm       # two-turn streaming smoke test with TTFT measurement
```

Without `DATABASE_URL` the rate limits and budgets are kept in memory (fine for local dev only). See `.env.example` for every variable.

## Roadmap

Langfuse tracing per agent; see `CLAUDE.md` for the slice plan.
