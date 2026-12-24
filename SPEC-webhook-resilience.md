# Spec Delta: Webhook Resilience

Status: approved

Delta to [SPEC.md](./SPEC.md). Anything not stated here is inherited from it.

## Objective

One failed Telegram call must never block the group's later messages or crash the bot.

## Current Behavior

Observed in production on 2026-12-24 (10:32–10:44 UTC): `sendMessage` failed repeatedly with
`400: Bad Request: message to be replied not found`, logged as `webhook_handler_failed`, and the
bot stopped responding.

1. Every reply sets `reply_parameters: { message_id }`. Telegram rejects the send if that message
   no longer exists. The likely cause here is a deleted message (not confirmed).
2. grammY's `webhookCallback` calls `bot.handleUpdate`, which throws a `BotError`. `bot.catch` runs
   **only for long polling**, so the handler in `src/bot/bot.ts` never runs in production.
3. If the error happens within 10s, `createWebhookServer` answers `500`. Telegram redelivers the
   same update with backoff, and newer updates wait behind it.
4. If it happens after 10s, the bot has already answered `200` (`onTimeout: 'return'`), and the
   late rejection is unhandled. Reproduced with grammy 1.48.0 on Node 24: the **process exits with
   code 1**, losing all in-memory drafts.

The comment in `src/server.ts` ("Handler errors still reach bot.catch via handleUpdate") is wrong.

## New Behavior

### 1. Handler errors are contained

- `createBot` registers an error-boundary middleware **first**, before the group allowlist:
  `try { await next() } catch (error) { report }`.
- `handleUpdate` therefore never rejects because of a handler error, both before and after the
  webhook timeout. The webhook answers `200` and Telegram does not redeliver.
- Reporting keeps the existing contract: call `options.onError(error)` if provided, otherwise log
  one JSON line: `level: "error"`, `event: "bot_unhandled_error"`, `updateId`, `chatId`, `error`
  (message string only). No message text, tokens, or request payloads.
- Remove the `bot.catch` registration (never reached in webhook mode) and fix the comment in
  `src/server.ts`.
- `createWebhookServer`'s `.catch` stays for failures outside handlers (for example a malformed
  request body still gets `500`).

### 2. Replies survive a missing original message

- Every send that uses `reply_parameters` also sets `allow_sending_without_reply: true`. There are
  13 sites: 10 in `handlers/message.ts`, 2 in `handlers/callback.ts`, 1 in `prompts.ts`.
- Build the object in one shared helper, for example `replyTo(messageId)` in `src/bot/prompts.ts`,
  so a new call site cannot silently omit the flag.
- The message is then sent without a quote. Text and keyboard are unchanged.

### 3. A failed button toast does not strand the draft

- For taps that change the draft (Confirm, Cancel, client, product, salesperson): if
  `answerCallbackQuery` fails, log one `level: "warn"` line, `event: "callback_answer_failed"`,
  and carry on (Confirm still calls `POST /bot/sales`; the others still update the message).

## Accepted Trade-off

An update whose handler fails is dropped. Telegram no longer retries it, including after transient
Telegram errors (`429`, `5xx`). The worker resends the message, and the log records the failure.
This also stops a redelivery from re-running extraction and creating a second draft.

## Success Criteria

Tests in `tests/integration/`, with mocked Telegram, LLM, and ERP:

1. A webhook `POST` whose `sendMessage` fails gets `200`, and `bot_unhandled_error` is logged.
2. A handler that fails **after** the webhook timeout causes no `unhandledRejection`, and the error
   is logged.
3. A reply to a release message carries `reply_parameters` equal to
   `{ message_id, allow_sending_without_reply: true }`. Cover one path each in the message handler,
   the callback handler, and `renderNextStep`.
4. Criteria 1 and 2 fail without the change.

Must not change:

- Wrong secret token returns `401`; malformed body returns `500`.
- Non-allowlisted chats cause zero LLM, ERP, or Telegram calls.
- `POST /bot/sales` only after Confirm, with the same `releaseKey` behavior. A Telegram failure
  after a successful sale is never reported as an ERP error, and the draft stays completed.

The existing assertion in `tests/integration/confirm-flow.test.ts` that expects
`reply_parameters` to equal `{ message_id: 80 }` needs the new flag.

Gate: `pnpm typecheck && pnpm lint && pnpm format:check && pnpm test`.

## Delivery

Branch from an up-to-date `main`. Merging to `main` deploys (`.github/workflows/deploy.yml`).

After deploy, Telegram redelivers whatever is still queued (kept for up to 24h), so no webhook reset
is needed. Old release messages may then produce prompts; nothing reaches the ERP without Confirm.
To discard them instead, call `setWebhook` with `drop_pending_updates=true` before deploying.

After deploy, check the logs: no repeating `webhook_handler_failed`, and a new test release gets a
reply.

## Boundaries

No new boundaries, dependencies, environment variables, or ERP changes.

## Out of Scope (Deferred)

- Retrying failed Telegram sends (for example `@grammyjs/auto-retry`): needs a new dependency.
- Telegram errors raised inside the handlers' `try` blocks are reported to the group with
  `formatErpError`: a separate wording and error-classification fix.
- Persisting drafts across restarts: already deferred in SPEC.md.

## Resolved Questions

1. If the original release message was deleted, the bot **still posts** the summary with
   **Confirm**, because nothing reaches the ERP without an explicit tap (approved 2026-12-24).
