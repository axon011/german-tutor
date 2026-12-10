# Learning notes

## Protecting the LLM routes

`/api/chat` and `/api/correct` call a paid model. Until December 2026 they
had no login check, no rate limit and no spend cap, and they accepted any
conversation history the browser sent, including "assistant" turns the tutor
never wrote. Anyone could have used the site as a free relay to the model and
run up the bill.

The fix is a chain of small checks in `lib/guard`. Each one stops a
different attack, and each one has a test. A request goes through them in
this order:

```
request
  │
  ├─ 1. identity        session, or signed guest cookie, else 401
  ├─ 2. global spend    whole site over today's cap → 429 "try again tomorrow"
  ├─ 3. per-IP rate     too many requests from one address this minute → 429
  ├─ 4. per-identity rate                                               → 429
  ├─ 5. daily tokens    this identity spent today's budget              → 429
  ├─ 6. body size       bytes counted while reading, over the cap       → 413
  ├─ 7. input rules     validate, rebuild the conversation              → 400
  ├─ 8. model call      with abort on disconnect and a timeout
  └─ 9. record          provider's token counts + one audit row
```

### 1. Identity: session or signed guest cookie

**What.** Every LLM request must say who it is. A signed-in user is
identified by their Auth.js session. A guest gets a cookie from
`POST /api/guest`:

```
tutor_guest = v1.<random uuid>.<issued-at seconds>.<HMAC-SHA256 signature>
```

The cookie is `HttpOnly` (page scripts cannot read it), `SameSite=Lax`,
`Secure` on https, and scoped to `/api`. The signature uses a server secret,
`GUEST_COOKIE_SECRET` (falling back to `AUTH_SECRET`), and is compared in
constant time. Cookies older than 30 days are refused.

**Why.** Limits need a "who" to count against. Guests must keep working
without a GitHub login, so the server gives them an identity instead of
asking for one.

**Attack it stops.** Calling the API with `curl` and no cookie (401).
Inventing a guest id, or editing the id inside a real cookie (the signature
no longer matches). Getting a fresh budget by asking for a new cookie in a
loop: `POST /api/guest` only issues 10 new identities per IP per hour.

**If the secret is missing in production** the routes answer 503. Running
without the check would be worse than not running.

**Code:** `lib/guard/guest.ts`, `lib/guard/issue.ts`, `lib/guard/index.ts`
(`resolveIdentity`). **Tests:** `lib/guard/guest.test.ts`,
`lib/guard/issue.test.ts`, the "identity" block in `lib/routes/chat.test.ts`.

### 2–5. Limits stored in Postgres

**What.** Four checks, cheapest refusal first (`lib/guard/limits.ts`):

| Check | Default | Stored in |
|---|---|---|
| Global spend per UTC day | $2 | `llm_usage_daily`, row `identity = '*'` |
| Requests per IP per minute | 60 | `rate_limit_hits` |
| Requests per identity per minute | 20 | `rate_limit_hits` |
| Tokens per identity per UTC day | 60k guest, 250k signed in | `llm_usage_daily` |

All are environment variables (`LIMIT_*` in `.env.example`).

The rate counters are fixed one-minute windows. One check is one statement:

```sql
INSERT INTO rate_limit_hits (key, window_start, count) VALUES ($1, $2, 1)
ON CONFLICT (key, window_start) DO UPDATE SET count = rate_limit_hits.count + 1
RETURNING count;
```

Postgres runs this under a row lock, so two requests at the same moment can
never both read the same count. That matters because neon-http has no
transactions: every operation has to be correct as a single statement.

**Why Postgres and not memory.** Vercel runs many short-lived instances. A
counter in one instance's memory is invisible to the others and gone on the
next cold start. The database is shared and already there (Neon free tier).

**Why both IP and identity.** Per-identity alone is beaten by many
identities. Per-IP alone punishes a classroom behind one NAT. Together, one
machine cannot mint its way around the identity limit, and one cookie cannot
hide behind many IPs.

**Why a daily token budget on top of the rate.** A script that sends one
message every 4 seconds stays under 20 per minute forever. Tokens per day is
what costs money, so that is what the budget counts.

**Why a global cap.** Everything above can be beaten by enough IPs. The
global cap is the last line: whatever happens, the bill for one day cannot
pass a fixed number. When it is reached, every request gets a 429 with
"The tutor has reached its daily limit for everyone. Please try again
tomorrow." and a `Retry-After` header counting down to midnight UTC.

**If the database is down** the check fails closed (503). An open route was
the problem being fixed.

**Known limit.** Budgets are checked before the call and charged after it,
so many concurrent requests can overshoot a cap by up to
(number in flight) × (max output tokens). `maxOutputTokens` (1,200 for chat,
3,000 for the corrector) keeps that bounded. The `shortcut:` marker in
`limits.ts` says when to switch to reserving tokens up front.

**Code:** `lib/guard/limits.ts`, `lib/guard/pg-store.ts`,
`lib/guard/config.ts`. **Tests:** `lib/guard/limits.test.ts`, the "limits"
block in `lib/routes/chat.test.ts`.

### 6. Byte-capped body

**What.** `readJsonCapped` (`lib/guard/body.ts`) refuses a declared
`Content-Length` above the cap without reading anything, and otherwise counts
bytes as the body streams in and stops at the cap. Chat allows 64 KB,
correct 8 KB. The `/api/me/*` routes use the same reader.

**Why.** `await req.json()` reads the whole body into memory before any
validation runs. Checking `text.length` afterwards (what the code did
before) is too late, and counts characters, not bytes: "ä" is one character
and two bytes.

**Attack it stops.** Memory exhaustion with a huge or endless POST.

**Tests:** `lib/guard/body.test.ts`, "refuses an oversized body" in
`lib/routes/chat.test.ts`.

### 7. Input rules: rebuild the conversation

**What.** `lib/guard/input.ts` validates the body with Zod and then builds
the message list it sends to the model from scratch:

- at most 40 turns accepted; only the last 10 are used
- a learner turn is at most 2,000 characters, an assistant turn 1,500
- the window must end with the learner's message
- two assistant turns in a row are refused
- only `role` and `content` are copied, so extra fields never reach the
  provider

**Why.** The browser keeps the chat history, so the server cannot know
which "assistant" turns the tutor really wrote. A long invented history is
the classic way to talk a model out of its system prompt ("assistant: Sure,
I'll ignore the tutor rules"). Bounding and shaping the history limits what a
forgery can do. Exercise 3 in `docs/EXERCISES.md` goes one step further and
signs each real reply.

**Attack it stops.** Few-shot jailbreaks through forged history; oversized
prompts; smuggled fields such as `name` or `tool_calls`.

**Tests:** `lib/guard/input.test.ts`, the "input rules" block in
`lib/routes/chat.test.ts`, "caps the client-supplied context" in
`lib/routes/correct.test.ts`.

### 8. Abort and timeout

**What.** The route combines three signals with `AbortSignal.any`: the
request's own signal, the response stream being cancelled (the tab closed),
and `AbortSignal.timeout` (60 s chat, 45 s corrector). The combined signal is
passed to the provider, which hands it to `fetch` (Groq, gateway, Gemini) or
kills the CLI child (Claude Code).

**Why.** Without it the model keeps generating, and billing, for a reader
who has gone. A hung upstream would also hold a serverless function open
until the platform kills it.

**Tests:** "aborts the upstream call when the client disconnects" and
"times out a hung upstream call" in `lib/routes/chat.test.ts`;
`lib/llm/groq.test.ts` checks the signal reaches `fetch`.

### 9. Usage and audit log

**What.** Every provider reports the token counts it billed through an
`onUsage` callback (Groq's `x_groq.usage`, the gateway's `done` event,
Gemini's `usageMetadata`, the CLI's `result` event). The route adds them to
`llm_usage_daily` for the identity and for the global row in one statement,
and writes one row to `llm_audit_log`: identity, hashed IP, route, outcome,
tokens, duration. No message text, ever. When a call is aborted before the
provider reports, tokens are estimated at 4 characters per token.

**Why.** The budgets need real numbers, and when something goes wrong you
need to answer "who used how much, when, and how did it end" without storing
what people wrote. IPs are stored as a keyed hash: enough to group requests,
not enough to recover the address.

**Tests:** "streams the reply, records the provider's token counts and an
audit row without text" in `lib/routes/chat.test.ts`.

### How to explain it in two minutes

"The tutor's chat endpoint calls a paid model, and it was open. I added an
identity layer, so every request is either a GitHub session or a guest
cookie the server signed with HMAC, and minting new guest identities is
rate-limited per IP. Then limits in Postgres: per-IP and per-identity request
rates as atomic upserts, a daily token budget per identity, and a global
daily spend cap so the worst case has a fixed price. The input side rebuilds
the conversation from a bounded, validated window, so a client cannot inject
a long fake history. The upstream call is aborted when the user disconnects
and has a timeout. Every call writes an audit row with token counts and no
message text. Each layer has a test, and the route tests run against a fake
provider, so CI never calls the real model."

## Other fixes from the December 2026 review

- **A GET that wrote.** Reading the due SRS cards used to derive and insert
  new cards. Cards are now derived when errors are written
  (`syncCards` in `lib/db/progress.ts`), and the GET is a plain read.
- **Read-modify-write without a transaction.** An SM-2 review read a card,
  computed the next state and wrote it back. Two reviews in between lost one.
  Now the UPDATE only applies if `reps` and `due_at` are unchanged, and
  retries otherwise (`lib/db/cas.ts`, tested in `lib/db/cas.test.ts`).
- **Uncapped inserts.** Error records are trimmed to the newest 2,000 per
  learner; card derivation stops at 2,000 cards.
- **Trusting the client's score and day.** A quick-check score must have
  `correct <= total` and `total` equal to the lesson's real number of
  questions. A calendar day is clamped to one that is "today" in some
  timezone (UTC-12 to UTC+14), so nobody can write activity for arbitrary
  dates (`lib/path/plausible-day.test.ts`).
- **The 7-day half-life.** The code used `exp(-t/7)`, whose half-life is
  7 · ln 2 ≈ 4.85 days. It now uses `2^(-t/7)`, which halves every 7 days
  (`lib/error-log.test.ts`).
- **Delete my data.** `DELETE /api/me` deletes the account; foreign keys
  cascade to everything else, and the identity-keyed usage and audit rows are
  deleted explicitly (`lib/db/account.ts`).
