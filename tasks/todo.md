# Tasks: MTProfi Warehouse Sale Telegram Bot — V1

See [plan.md](./plan.md) for architecture decisions and risks, and [SPEC.md](../SPEC.md) for full requirements.

> **Status (2026-12-06):** Tasks 1–7 are implemented (commits `6e8310b`, `c9870f0`, `8f4bb10`, `3b2fab4`). The full gate passes: typecheck, lint, format, 55 tests in 9 files, and coverage of 87–95% lines on `src/parser/`, `src/erp/`, `src/state/`, and `src/bot/handlers/`. `pnpm build` emits `dist/index.js`. The per-task checkboxes below were never ticked one by one. The manual checks in them have not been re-verified. No V1 task remains; deployment (Azure, webhook registration) is next.

---

## Task 1: Initialize `pnpm` TypeScript workspace, tooling, and Zod env config

**Description:** Bootstrap the Node.js 20+ ESM TypeScript project with `pnpm`, `eslint`, `prettier`, `vitest`, `.env.example`, and a `zod`-validated configuration loader in `src/config/env.ts` covering Telegram, Azure OpenAI, ERP API, and server settings.

**Acceptance criteria:**
- [ ] `package.json` defines `dev`, `build`, `typecheck`, `test`, `lint`, and `format:check` scripts using `pnpm`
- [ ] `tsconfig.json` enables `strict: true` and `noUncheckedIndexedAccess: true`
- [ ] `src/config/env.ts` validates `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `ALLOWED_GROUP_IDS`, `ERP_API_BASE_URL`, `ERP_API_TOKEN`, `AZURE_OPENAI_ENDPOINT`, `AZURE_OPENAI_API_KEY`, `AZURE_OPENAI_DEPLOYMENT`, `AZURE_OPENAI_API_VERSION`, `PORT`, and `TZ` (`Asia/Tashkent` default)
- [ ] `.env.example` documents all required and optional environment variables without secrets

**Verification:**
- [ ] Tests pass: `pnpm test tests/unit/env.test.ts`
- [ ] Build succeeds: `pnpm typecheck && pnpm build && pnpm lint`
- [ ] Manual check: invalid/missing env vars produce clear Zod validation errors without printing secret values

**Dependencies:** None

**Files likely touched:**
- `package.json`
- `tsconfig.json`
- `eslint.config.mjs`
- `.env.example`
- `src/config/env.ts`
- `tests/unit/env.test.ts`

**Estimated scope:** Medium (5–6 small config/bootstrap files)

---

## Task 2: Implement ERP Zod types, formatting helpers, and `/bot/*` HTTP client

**Description:** Create Zod schemas and TypeScript types matching `telegram-bot-api-guide.md`, pure helpers for 2-decimal string formatting (`"10.00"`), `Asia/Tashkent` `YYYY-MM-DD` dates, and `releaseKey` sanitization (`<chatId>:<messageId>`), plus `ErpClient` covering `GET /bot/products`, `GET /bot/clients`, `GET /bot/salespeople`, and `POST /bot/sales` with Bearer auth, `X-Requested-With: mtprofi`, retry logic, and typed `ErpApiError` parsing.

**Acceptance criteria:**
- [ ] `ErpClient` sends `Authorization: Bearer <token>` on every request and `X-Requested-With: mtprofi` on `POST /bot/sales`
- [ ] `POST /bot/sales` treats both `201` and `200` as success, retries `5xx`/network timeouts with the exact same `releaseKey`, and never retries `4xx` automatically
- [ ] Non-2xx responses parse `{ statusCode, message, error, code?, params? }` into a typed `ErpApiError`
- [ ] Decimal formatter outputs valid 2-decimal strings (`"0.00"`–`"100.00"` for `discountPct`, `> 0` for `quantity`) without floating-point drift

**Verification:**
- [ ] Tests pass: `pnpm test tests/unit/erp-client.test.ts`
- [ ] Build succeeds: `pnpm typecheck && pnpm lint`
- [ ] Manual check: mock `fetch` verifies headers, retry counts, `200` vs `201` handling, and error code parsing

**Dependencies:** Task 1

**Files likely touched:**
- `src/erp/types.ts`
- `src/erp/format.ts`
- `src/erp/client.ts`
- `tests/unit/erp-client.test.ts`

**Estimated scope:** Medium (4 files)

---

## Checkpoint: After Tasks 1–2
- [ ] `pnpm typecheck` passes
- [ ] `pnpm lint` passes
- [ ] `pnpm test` passes
- [ ] `pnpm build` succeeds cleanly

---

## Task 3: Build Azure OpenAI Uzbek release classifier & extractor

**Description:** Implement the `ExtractedReleaseSchema` and `ReleaseExtractor` using the `openai` SDK's `AzureOpenAI` client with structured JSON schema output so unstructured Uzbek (Latin and Cyrillic) warehouse messages are classified (`isWarehouseRelease`) and parsed into client, optional salesperson, optional `saleDate`/`deliveryAddress`/`notes`, and `1–200` line items while casual chat returns `isWarehouseRelease: false`.

**Acceptance criteria:**
- [ ] `ExtractedReleaseSchema` enforces `quantity > 0`, `discountPct` in `0–100`, `saleDate` as `YYYY-MM-DD | null`, and `items.length <= 200`
- [ ] Uzbek Latin and Cyrillic examples (with/without salesperson, multi-item, discounts, casual chat) parse reliably in mocked structured-output tests
- [ ] Invalid LLM JSON or schema violations fail safely with a typed extraction error rather than crashing the bot

**Verification:**
- [ ] Tests pass: `pnpm test tests/unit/extractor.test.ts`
- [ ] Build succeeds: `pnpm typecheck && pnpm lint`
- [ ] Manual check: prompt instructions explicitly target Uzbek Latin & Cyrillic and leave `paymentMethod` out (fixed to `"cash"`)

**Dependencies:** Task 1

**Files likely touched:**
- `src/parser/schema.ts`
- `src/parser/extractor.ts`
- `tests/unit/extractor.test.ts`

**Estimated scope:** Medium (3 files)

---

## Task 4: Implement catalog matcher and Uzbek message/error formatters

**Description:** Build pure matching logic in `src/erp/matcher.ts` to resolve extracted queries against ERP products (flagging `price === null` as unpriced), clients (by name/company), and salesperson emails (including Uzbek Latin/Cyrillic transliteration normalization against email local-parts), alongside Uzbek formatters in `src/bot/formatters.ts` for confirmation summaries, clarification prompts, and every ERP error `code` in `telegram-bot-api-guide.md`.

**Acceptance criteria:**
- [ ] Matcher distinguishes `resolved`, `ambiguous` (returns candidate list), `not_found`, and `no_price` (`product.price === null`)
- [ ] Salesperson matcher handles Uzbek Latin and Cyrillic names against email local-parts (e.g., `"Сардор"` / `"Sardor"` -> `sardor@...`)
- [ ] Formatter renders clean Uzbek summaries (client, salesperson email, date, `Naqd`, items with unit price/discount/line total, grand total) and maps all documented error codes (`invalid_input`, `not_allowed`, `client_not_found`, `user_not_found`, `product_not_found`, `product_inactive`, `product_no_price`, `salesperson_not_seller`, `sale_numbers_exhausted`, `401`)

**Verification:**
- [ ] Tests pass: `pnpm test tests/unit/matcher.test.ts tests/unit/formatters.test.ts`
- [ ] Build succeeds: `pnpm typecheck && pnpm lint`
- [ ] Manual check: all Uzbek output strings escape Telegram HTML/Markdown special characters safely

**Dependencies:** Task 2, Task 3

**Files likely touched:**
- `src/erp/matcher.ts`
- `src/bot/formatters.ts`
- `tests/unit/matcher.test.ts`
- `tests/unit/formatters.test.ts`

**Estimated scope:** Medium (4 files)

---

## Checkpoint: After Tasks 3–4
- [ ] `pnpm typecheck` passes
- [ ] `pnpm lint` passes
- [ ] `pnpm test` passes

---

## Task 5: Build in-memory pending-draft store with 24h TTL and confirm lock

**Description:** Implement `PendingSaleStore` in `src/state/pending-sales.ts` to manage draft lifecycle (`awaiting_salesperson`, `awaiting_selection`, `ready`, `confirming`, `completed`, `cancelled`), map bot prompt message IDs back to drafts (so replies with a salesperson name resolve the right draft), enforce atomic confirm locking, and expire entries after 24h TTL.

**Acceptance criteria:**
- [ ] Supports lookup by `draftId` and by `(chatId, botPromptMessageId)` for reply-based salesperson input
- [ ] `acquireConfirmLock(draftId)` succeeds at most once concurrently; `releaseConfirmLock` re-enables retry if a transient ERP error occurs
- [ ] Entries older than TTL (default 24h) expire automatically and return `null` on lookup

**Verification:**
- [ ] Tests pass: `pnpm test tests/unit/pending-sales.test.ts`
- [ ] Build succeeds: `pnpm typecheck && pnpm lint`
- [ ] Manual check: fake-timer tests confirm TTL expiry and concurrent lock safety

**Dependencies:** Task 2

**Files likely touched:**
- `src/state/pending-sales.ts`
- `tests/unit/pending-sales.test.ts`

**Estimated scope:** Small (2 files)

---

## Task 6: Implement group message, missing-salesperson reply, and candidate-selection handlers

**Description:** Set up the `grammY` bot instance with `ALLOWED_GROUP_IDS` middleware and error boundary, plus handlers for group text messages (extract -> resolve client, products, salesperson -> ask for salesperson name if omitted -> show quick-pick inline buttons if client/product/salesperson is ambiguous -> otherwise post **Confirm / Cancel** summary) and reply/candidate callbacks.

**Acceptance criteria:**
- [ ] Messages outside `ALLOWED_GROUP_IDS` (including private DMs) are ignored with zero LLM or ERP calls
- [ ] Casual Uzbek chat returns `isWarehouseRelease: false` and produces zero replies or ERP calls
- [ ] Missing salesperson prompts in the group asking for a name; replying to that prompt resolves `salespersonId` and advances to **Confirm / Cancel** (or candidate buttons if multiple emails match)
- [ ] Unpriced products (`price === null`) or missing clients stop before **Confirm** with a clear Uzbek explanation

**Verification:**
- [ ] Tests pass: `pnpm test tests/integration/message-flow.test.ts`
- [ ] Build succeeds: `pnpm typecheck && pnpm lint`
- [ ] Manual check: full `grammY` `handleUpdate` integration tests cover casual chat, unauthorized chat, missing salesperson reply, and ambiguous product selection

**Dependencies:** Task 3, Task 4, Task 5

**Files likely touched:**
- `src/bot/bot.ts`
- `src/bot/handlers/message.ts`
- `src/bot/handlers/callback.ts`
- `tests/integration/message-flow.test.ts`

**Estimated scope:** Medium (4 files)

---

## Task 7: Implement Confirm/Cancel sale creation and HTTPS webhook entrypoint

**Description:** Complete **Confirm / Cancel** callback handling in `src/bot/handlers/callback.ts` (calling `POST /bot/sales` with `paymentMethod: "cash"`, `saleDate` in `Asia/Tashkent`, and `releaseKey: "<chatId>:<messageId>"`, editing the group message with the sale `number` on `200`/`201` or mapped Uzbek error on failure), and build the Node HTTPS webhook server (`POST /webhook/telegram` with secret-token check + `GET /health`) and `src/index.ts` entrypoint.

**Acceptance criteria:**
- [ ] Anyone in the authorized group can tap **Confirm** or **Cancel**; callbacks from unauthorized chats or expired drafts are rejected gracefully
- [ ] **Confirm** submits `POST /bot/sales` once under double-taps, sets `paymentMethod: "cash"`, updates the message with `SAL-...` on `201` or `200`, and keeps transient failures retryable
- [ ] **Cancel** edits the summary message to cancelled and makes zero ERP write calls
- [ ] `POST /webhook/telegram` rejects invalid `X-Telegram-Bot-Api-Secret-Token` with `401` and forwards valid updates to `grammY`; `GET /health` returns `200 { ok: true }`

**Verification:**
- [ ] Tests pass: `pnpm test --coverage` (>= 85% coverage on `src/parser/`, `src/erp/`, `src/state/`, `src/bot/handlers/`)
- [ ] Build succeeds: `pnpm typecheck && pnpm lint && pnpm format:check && pnpm build`
- [ ] Manual check: webhook integration test exercises HTTP `POST /webhook/telegram` -> `Confirm` -> mocked `POST /bot/sales`

**Dependencies:** Task 6

**Files likely touched:**
- `src/bot/handlers/callback.ts`
- `src/server.ts`
- `src/index.ts`
- `tests/integration/confirm-flow.test.ts`
- `tests/integration/webhook.test.ts`

**Estimated scope:** Medium (5 files)

---

## Checkpoint: Complete
- [x] `pnpm typecheck` passes
- [x] `pnpm lint` and `pnpm format:check` pass
- [x] `pnpm test --coverage` passes (>= 85% target on core modules)
- [x] `pnpm build` produces runnable `dist/index.js`
- [x] Review with human before starting implementation or deploying
