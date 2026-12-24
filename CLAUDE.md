# mtprofi-tg-bot

Telegram group bot that turns unstructured **Uzbek (Latin + Cyrillic)** warehouse-release messages into **cash** sales in the Milk Tex Profi Nest.js ERP, via the ERP's `/bot/*` API, only after someone taps **Confirm** in the group.

## Source of truth (read the relevant one, not all)

| Need | File |
|---|---|
| Requirements, boundaries, success criteria | `SPEC.md` (approved V1, wins on conflict) |
| ERP endpoints, payload/response shapes, error codes | `telegram-bot-api-guide.md` |
| Why the architecture is what it is | `docs/decisions/00{1,2,3,4}-*.md` |
| Task status / next task | `tasks/todo.md`, `tasks/plan.md` |

`docs/intent/warehouse-sale-bot.md` still mentions Russian; Russian was deferred to V2 (SPEC.md, ADR-002). V1 is Uzbek-only.

## Stack

Node >=20, pnpm, TypeScript 5 strict ESM (`NodeNext`, `noUncheckedIndexedAccess`), grammY (HTTPS webhook), `openai` SDK `AzureOpenAI` (strict `json_schema` output), zod, vitest, eslint (typescript-eslint) + prettier.

## Commands

- Install: `pnpm install`
- Full gate (run before saying done/committing): `pnpm typecheck && pnpm lint && pnpm format:check && pnpm test`
- Single test file: `pnpm test tests/unit/matcher.test.ts`
- Coverage: `pnpm test --coverage`
- Format: `pnpm format`
- Dev: `pnpm dev` (needs a real `.env`; tests never do)

## Layout

- `src/index.ts`: startup wiring (`await bot.init()` before serving), graceful shutdown
- `src/server.ts`: Node `http` handler, `POST /webhook/telegram` (secret-token check) and `GET /health`
- `src/config/env.ts`: zod env schema
- `src/parser/`: `ExtractedRelease` schema + Azure OpenAI extractor (`ReleaseExtractor`), `resolver.ts` (`CatalogResolver`: second model call for unmatched names)
- `src/erp/`: zod types, `format.ts` (2-decimal strings, Tashkent dates, `releaseKey`), `client.ts` (`ErpClient`, `ErpApiError`, retries), `matcher.ts` (Cyrillic→Latin matching), `pricing.ts` (pieces→kg, discounts, quantity replies), `catalog.ts` (fetch all pages)
- `src/state/pending-sales.ts`: `PendingSaleStore` / `InMemoryPendingSaleStore` (TTL, confirm lock)
- `src/bot/`: `bot.ts` (group allowlist, error boundary), `prompts.ts`, `formatters.ts` (Uzbek HTML + error-code text), `handlers/{message,callback}.ts`
- `tests/unit/`, `tests/integration/`: mirror `src/`; integration tests drive real grammY `Update`s through `createBot` with mocked deps

## Conventions

- Named exports only; relative imports carry `.js` extension (`'../erp/client.js'`).
- Handlers are factories taking an injected deps object (`createCallbackHandler({ erp, store })`). Never construct `ErpClient`, `ReleaseExtractor`, or the store inside a handler: inject it so tests can mock it.
- Validate every external input with zod: env, LLM output, ERP responses and errors.
- ERP numbers (`quantity`, `discountPct`, prices) are strings with 2 decimals, always via `formatErpDecimal`. Never `toString()`/`toFixed` ad hoc.
- Dates: `YYYY-MM-DD` in `Asia/Tashkent`.
- Branch on ERP error `code` + `params`, never on `message` text.
- All user-facing bot text is Uzbek (Latin). Keep wording in `formatters.ts` / `prompts.ts`.
- Telegram `callback_data` must stay ≤64 bytes (draft ids are 8-char base64url; formats like `ok:<id>`, `pr:<id>:<idx>:<productId>`).
- Prettier: single quotes, trailing commas, width 100. Unused args prefixed `_`.
- No `any` except at a narrowed external boundary.
- Structured JSON logs, never tokens, keys, or full secrets.

## Invariants (do not break)

- Only process chats in `ALLOWED_GROUP_IDS`: zero LLM/ERP calls otherwise, no DMs.
- `POST /bot/sales` only after an explicit Confirm tap; always send `X-Requested-With: mtprofi` and `releaseKey = "<chatId>:<messageId>"`; reuse the same key on retry.
- `201` and `200` from `POST /bot/sales` are both success. Retry only 5xx/network, never 4xx.
- `paymentMethod` is always `"cash"` in V1. Block Confirm if any product has `price: null`.
- The bot never creates clients, changes prices/stock, or edits/cancels existing sales.

## Ask first

- Endpoints or fields not in `telegram-bot-api-guide.md`
- New dependencies
- Persistent storage (Redis/Postgres) in place of the in-memory store
- Changing the LLM schema in a way that breaks `ExtractedRelease`

## Never

- Commit `.env` or any token/key. `.env.example` holds placeholders only.
- Call live Telegram, Azure OpenAI, or ERP from tests.
