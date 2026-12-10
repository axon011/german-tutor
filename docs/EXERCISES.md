# Exercises: protecting the LLM routes

Five exercises on the code in `lib/guard`. Do them in order; each one builds
on reading the previous layer. Write the test first, watch it fail, then
change the code. Run `npm test` after each.

## 1. Break the guest cookie (30 min)

Read `lib/guard/guest.ts`.

1. In a test, sign a cookie, change one character of the id, and confirm
   `verifyGuest` returns `null`. Now change one character of the signature.
2. Replace `timingSafeEqual` with `===` and explain, in two sentences, what a
   timing attack on this comparison would need and why the fix matters even
   if the attack is hard in practice.
3. Question to answer in writing: the cookie holds no expiry flag the server
   can revoke. How would you log out one stolen guest cookie early? (Hint: a
   deny-list table, or a per-guest "generation" number in the payload.)

## 2. Sliding window instead of fixed window (60 min)

The rate limit counts requests in fixed one-minute windows, so a client can
send 20 requests at 12:00:59 and 20 more at 12:01:00: 40 in two seconds.

1. Write a test in `lib/guard/limits.test.ts` that shows this burst passing.
2. Implement a sliding-window approximation: weight the previous window's
   count by the fraction of it still inside the last 60 seconds and add the
   current count. Keep it to one or two SQL statements in `pg-store.ts`.
3. Make your test pass and the existing ones still pass.

## 3. Sign the tutor's replies (90 min)

The server still accepts assistant turns it cannot verify (bounded, but
unverified). Make forged history impossible:

1. When a reply finishes, send an extra SSE event with an HMAC of
   `(identity, reply text)` under the guest secret.
2. Have `components/Chat.tsx` keep that signature on the message and send it
   back with the history.
3. In `buildConversation`, drop any assistant turn whose signature does not
   verify (drop, not refuse, so a page reload after a deploy degrades
   gracefully).
4. Test: a forged assistant turn never reaches the fake provider; a real one
   does.

## 4. Reserve tokens before the call (60 min)

Read the `shortcut:` marker in `lib/guard/limits.ts`. Today 10 concurrent
requests can each pass the budget check and overshoot it together.

1. Write a test with the memory store that starts 10 requests at once against
   a budget that only fits 2, and count how many get through.
2. Change the flow: reserve `maxOutputTokens` plus an input estimate in the
   same upsert that checks the budget (`... RETURNING tokens` and compare),
   then refund the difference in `finish()`.
3. Your test should now let exactly 2 through. Delete the shortcut marker.

## 5. Read the audit log like an operator (45 min)

Assume the global cap was hit at 15:00 UTC.

1. Write the SQL that lists the 10 identities with the most tokens today,
   with their request count and how many of their calls ended `aborted` or
   `timeout`.
2. Write the SQL that shows, per hashed IP, how many distinct guest
   identities made requests today. What number would make you suspect cookie
   minting, and which limit would you lower?
3. Add one index to `lib/db/schema.ts` that makes query 2 fast, and generate
   the migration with `npm run db:generate`. Explain why you chose its column
   order.
