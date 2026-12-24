# Spec: MTProfi Warehouse Sale Telegram Bot — V1

## Objective

Build a standalone Telegram group bot (`mtprofi-tg-bot`) that turns unstructured Uzbek (Latin and Cyrillic) warehouse-release messages into confirmed sales in the Milk Tex Profi Nest.js ERP hosted in Azure, following [telegram-bot-api-guide.md](./telegram-bot-api-guide.md).

Workers already report outgoing goods in a dedicated Telegram group. Today, those messages must be manually re-entered into the ERP. In V1, the bot monitors the configured Telegram group(s), ignores casual conversation, extracts line items, client, salesperson, and optional delivery/discount/note fields from real release messages (always setting `paymentMethod` to `"cash"`), resolves IDs via the ERP `/bot/*` endpoints, asks for clarification if anything is missing or ambiguous, and posts a **Confirm / Cancel** summary. Anyone in the authorized group can tap **Confirm** to create the sale (`status: "created"`, `isPaid: false`) or **Cancel** to discard it.

### Core User Flow

1. A worker posts an unstructured Uzbek (Latin or Cyrillic) message in the authorized Telegram group (e.g., `"Али акага 50 та труба 20мм кетди, сотувчи Сардор"` or `"StroyServisga 20 qop sement chiqib ketdi"`).
2. The bot classifies the message:
   - **Not a warehouse release** (casual chat, greetings, questions): ignored silently.
   - **Warehouse release**: parsed into structured draft data (`clientQuery`, `salespersonQuery?`, `saleDate?`, `deliveryAddress?`, `notes?`, `items: [{ productQuery, quantity, discountPct? }]`). `paymentMethod` is always `"cash"` in V1.
3. The bot queries the Nest.js ERP `/bot/*` endpoints to resolve IDs:
   - `GET /bot/clients?search=...` -> resolve `clientId` (bot never creates clients; if missing, instruct staff to add the client in ERP first).
   - `GET /bot/products?search=...` -> resolve `productId` for each item and verify `price !== null` (if `price === null`, block confirmation and inform the group that the product has no active price in ERP).
   - `GET /bot/salespeople` -> resolve `salespersonId` by matching `salespersonQuery` against salesperson emails.
   - **Missing or ambiguous required field** (`clientId`, `productId`, `salespersonId`):
     - If `salespersonQuery` was not mentioned in the message, the bot replies asking for the salesperson's name; when someone replies to the bot's prompt with a name, the bot resolves `salespersonId` against `/bot/salespeople` (showing inline quick-pick buttons if multiple emails match).
     - For ambiguous client/product matches, the bot replies with inline quick-pick buttons or asks for clarification before showing final **Confirm / Cancel**.
4. Once all required fields are resolved, the bot replies with an Uzbek summary (client name/company, salesperson email, sale date defaulting to today in `Asia/Tashkent` (`UTC+5`) if omitted, `Naqd (cash)`, matched products with quantities, ERP `unitPrice`, optional `discountPct`, estimated line/order totals) and **Confirm / Cancel** inline buttons.
5. Anyone in the authorized group taps **Confirm** or **Cancel**:
   - **Confirm**: bot sends `POST /bot/sales` with `releaseKey: "<chatId>:<messageId>"`, `Authorization: Bearer <token>`, and `X-Requested-With: mtprofi`. Both `201 Created` and `200 OK` (idempotent repeat) are treated as success. The bot edits the summary message with the returned ERP sale `number` (e.g. `SAL-2026-0042`), `total`, and who confirmed it.
   - **Cancel**: bot edits the summary message to mark it cancelled and sends nothing to the ERP.
   - **ERP error (`4xx`)**: bot maps the error `code` + `params` (never relying on `message` wording) to a clear Uzbek explanation in the group and leaves retryable/fixable drafts handled cleanly; `5xx`/network errors retry with the same `releaseKey`.

### Real message format (2026-12-24)

The group's real messages differ from the examples above. The [design](./docs/superpowers/specs/2026-12-24-sample-message-handling-design.md) has the details; where the text above differs, these rules apply:

- **Payment wording** goes to the sale notes. `paymentMethod` stays `cash`.
- **Pieces** are converted to kg by the product's pack size (`quantity × packSize`).
- **Prices:** a message price is per the unit written next to it, else the item's unit, else kg. A price below the ERP price becomes a discount of up to 20%; a larger difference or a higher price only shows a ⚠️. A written discount is used as is.
- **Missing quantity** is asked, one item at a time (also when the unit is missing, or pieces are given for a product without a pack size). A reply fills only the item that was asked about.
- **Salesperson:** a name in the message wins. If none is named, the poster's salesperson from `TELEGRAM_SALESPERSONS` is the default; otherwise the bot asks.
- **Names:** a client or product without an exact ERP match is matched by a second model call ([ADR-004](./docs/decisions/004-second-model-call-for-catalog-matching.md)).
- **Duplicates:** the summary warns when another draft that was not cancelled has the same client, date, products and quantities. Confirm stays available.

## ERP Integration Contract

Full API details live in [telegram-bot-api-guide.md](./telegram-bot-api-guide.md). Key rules enforced by this spec:

- **Base URL & Auth:** `ERP_API_BASE_URL` (e.g. `https://api.<domain>/api/v1`), `Authorization: Bearer <token>` on every request, plus `X-Requested-With: mtprofi` on `POST /bot/sales`.
- **Endpoints used:**
  - `GET /bot/products?search=&page=&pageSize=`
  - `GET /bot/clients?search=&page=&pageSize=`
  - `GET /bot/salespeople` (unpaged list of `{ id, email }`)
  - `POST /bot/sales`
- **Formatting rules:**
  - Money, quantities, and percents (`quantity`, `discountPct`, `price`, `total`, etc.) are **strings with at most 2 decimals** (e.g. `"10.00"`).
  - Dates (`saleDate`) use `YYYY-MM-DD`.
  - `releaseKey` is `1–64` characters from `[A-Za-z0-9:_-]`, derived deterministically per release (`<chatId>:<messageId>`), and reused identically across retries/double-taps.
  - `deliveryAddress`: omitted when not specified so ERP uses the client's address.
  - `items`: `1` to `200` lines; `quantity > 0`; `discountPct` `0–100` (defaults to `"0.00"`).
- **Error `code` mapping:** Handle `invalid_input`, `not_allowed`, `client_not_found`, `user_not_found`, `product_not_found`, `product_inactive`, `product_no_price`, `salesperson_not_seller`, `sale_numbers_exhausted`, and `401` (missing/revoked token) explicitly in Uzbek.

## Tech Stack

- **Runtime & Package Manager:** Node.js `>=20` LTS, `pnpm`, TypeScript `^5.x` (`strict: true`, ESM)
- **Telegram Bot Framework:** `grammY` (`grammy`) running in **HTTPS webhook** mode (with secret-token header verification and `GET /health` endpoint)
- **LLM Extraction & Classification:** **Azure OpenAI** (`openai` SDK `AzureOpenAI` client with structured JSON output)
- **Validation:** `zod` for environment config, LLM structured output, and ERP API response/request schemas
- **HTTP Client:** Built-in `fetch` (`undici`) with timeouts and `releaseKey`-safe retry handling on GETs and 5xx/network errors
- **Testing:** `vitest` (unit + mocked integration tests)
- **Linting & Formatting:** `eslint` (typescript-eslint) + `prettier`
- **Hosting (Target):** Standalone HTTPS service in Azure (Azure Container Apps or Azure App Service, single always-on replica)
- **Pending draft store:** In-memory store with 24h TTL (no external Redis/DB required in V1)

## Commands

```bash
# Install dependencies
pnpm install

# Run in development with watch/reload
pnpm dev

# Type-check without emitting
pnpm typecheck

# Build production JS into dist/
pnpm build

# Run unit & integration tests with coverage
pnpm test --coverage

# Lint and format check
pnpm lint
pnpm format:check
```

## Project Structure

```text
src/
├── index.ts                 # Entrypoint: loads config, wires dependencies, starts bot
├── config/
│   └── env.ts               # Zod-validated environment configuration
├── bot/
│   ├── bot.ts               # grammY bot setup, group allowlist middleware, error boundary
│   ├── handlers/
│   │   ├── message.ts       # Group text message handler -> classify, parse, match, reply
│   │   └── callback.ts      # Inline button handler (Confirm / Cancel / candidate selection)
│   └── formatters.ts        # Uzbek summary, error-code messages, and decimal formatting
├── parser/
│   ├── schema.ts            # Zod schemas for classification + extracted release intent
│   └── extractor.ts         # LLM prompt & structured extraction (Uzbek Latin/Cyrillic -> JSON)
├── erp/
│   ├── client.ts            # Nest.js ERP HTTP client (Bearer auth, X-Requested-With, retries)
│   ├── types.ts             # Zod schemas & TS types matching telegram-bot-api-guide.md
│   └── matcher.ts           # Candidate matching for clients, products, and salesperson emails
└── state/
    └── pending-sales.ts     # Pending draft store with TTL & local Confirm lock
tests/
├── unit/                    # Pure logic tests (matcher, formatters, schema, decimal formatting, state)
└── integration/             # End-to-end bot flow tests with mocked Telegram + ERP + LLM
docs/
└── intent/                  # Confirmed intent documents
```

## Code Style

- Strict TypeScript (`strict: true`, `noUncheckedIndexedAccess: true`); no `any` outside explicitly narrowed external boundaries.
- Validate all external inputs (env vars, LLM JSON outputs, ERP HTTP responses/errors) with `zod`.
- Inject external clients (`ErpClient`, `ReleaseExtractor`, `PendingSaleStore`) into handlers so flows are testable without live Telegram, LLM, or ERP calls.
- Format all numeric ERP inputs (`quantity`, `discountPct`) via a dedicated helper guaranteeing `"0.00"`-style 2-decimal strings and never floating-point string artifacts.
- Log structured JSON (without tokens, secrets, or raw credentials).

Example handler pattern:

```ts
import { z } from 'zod';

export const ExtractedReleaseSchema = z.object({
  isWarehouseRelease: z.boolean(),
  clientQuery: z.string().trim().min(1).nullable(),
  salespersonQuery: z.string().trim().min(1).nullable(),
  saleDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  deliveryAddress: z.string().trim().min(1).nullable(),
  notes: z.string().trim().nullable(),
  items: z
    .array(
      z.object({
        productQuery: z.string().trim().min(1),
        quantity: z.number().positive(),
        discountPct: z.number().min(0).max(100).optional(),
      }),
    )
    .max(200),
});

export type ExtractedRelease = z.infer<typeof ExtractedReleaseSchema>;
```

## Testing Strategy

- **Framework:** `vitest`
- **Unit tests (`tests/unit/`):**
  - LLM output schema validation (valid Uzbek Latin/Cyrillic payloads, non-release chat, malformed/negative quantities, >200 items).
  - Catalog matching (clients by name/company, products by name/SKU/ID, `price === null` detection, salesperson matching against email local-parts).
  - Decimal formatting (`formatErpDecimal`) & `releaseKey` generation (`<chatId>:<messageId>`, allowed character validation).
  - Error mapping for every ERP error `code` in `telegram-bot-api-guide.md`.
  - Pending sale state machine (TTL expiry, double-tap Confirm lock, Cancel after Confirm rejected, retry allowed on transient error).
- **Integration tests (`tests/integration/`):**
  - Full `grammY` update simulation with mocked `ErpClient` and `ReleaseExtractor`:
    - Casual group chat -> ignored (no reply, no ERP call).
    - Valid Uzbek release message -> summary posted -> group member taps Confirm -> `POST /bot/sales` called with `X-Requested-With: mtprofi` and `releaseKey` -> `201` or `200` handled -> message updated with sale `number`.
    - Non-allowlisted chat ID -> ignored.
    - Missing/ambiguous client, product, salesperson, or `price: null` product -> clarification/selection prompt instead of Confirm.
- **Coverage target:** `>= 85%` line/branch coverage on `src/parser/`, `src/erp/`, `src/state/`, and `src/bot/handlers/`.

## Boundaries

- **Always:**
  - Restrict bot processing strictly to configured Telegram group chat ID(s) (`ALLOWED_GROUP_IDS`).
  - Validate every LLM extraction and ERP response/error with `zod` before acting on it.
  - Require explicit **Confirm** button tap before calling `POST /bot/sales`.
  - Send `X-Requested-With: mtprofi` and a deterministic `releaseKey` (`<chatId>:<messageId>`) on every `POST /bot/sales` request and retry with the same `releaseKey`.
  - Treat `201` and `200` from `POST /bot/sales` identically as recorded sales, and branch error messages on `code` + `params` rather than `message`.
  - Keep `pnpm typecheck`, `pnpm lint`, and `pnpm test` passing before any commit.
- **Ask first:**
  - Changing or adding endpoints/fields beyond `telegram-bot-api-guide.md`.
  - Adding external databases/caches (e.g., Redis/PostgreSQL) vs. in-memory pending-draft state for V1.
  - Adding new `pnpm` dependencies beyond the core stack listed above.
- **Never:**
  - Commit `.env`, `ERP_API_TOKEN`, `TELEGRAM_BOT_TOKEN`, or LLM API keys.
  - Auto-create an ERP sale from an unconfirmed free-text message.
  - Process messages from unauthorized groups or private DMs.
  - Attempt to create clients, modify prices/stock, or edit/approve/cancel existing ERP sales from the bot.

## Success Criteria

1. **Group scoping:** Messages from any chat ID not in `ALLOWED_GROUP_IDS` are ignored with zero ERP or LLM calls.
2. **Casual chat filtering:** Non-release Uzbek chat messages trigger no reply and no ERP API write calls.
3. **Uzbek extraction:** Unstructured Uzbek (Latin & Cyrillic) warehouse-release messages with 1–200 line items, quantities, client, salesperson, and optional discounts/notes are parsed into valid `ExtractedRelease` objects (`paymentMethod` fixed to `"cash"`).
4. **Catalog & field resolution:** Client, active priced products (`price !== null`), and salesperson are resolved before enabling **Confirm**; missing salesperson triggers a follow-up prompt asking for a name, and ambiguous/missing matches or unpriced products surface actionable Uzbek prompts.
5. **Safe idempotent confirmation:** Anyone in the authorized group can tap **Confirm** or **Cancel**; **Confirm** sends `POST /bot/sales` with `releaseKey` and `X-Requested-With: mtprofi`, handles both `201` and `200`, and updates the Telegram message with the ERP sale `number`; **Cancel** prevents any ERP write.
6. **Error handling & retry safety:** Every documented ERP error `code` produces a clear Uzbek explanation; `5xx`/network timeouts retry using the same `releaseKey` without creating duplicate sales.
7. **Verification:** `pnpm typecheck`, `pnpm lint`, and `pnpm test` all pass with mocked Telegram, LLM, and ERP layers.

## Out of Scope (Deferred)

- **Russian and other languages** — V2: V1 supports Uzbek (Latin & Cyrillic) only to keep prompts, formatting, and testing focused.
- **Non-cash payment methods (`bank_transfer`, `card`)** — V2: V1 always submits `paymentMethod: "cash"`.
- **Edit/approve/cancel/pay ERP sales from Telegram** — V2/ERP-only: per `telegram-bot-api-guide.md`, the bot only creates `created` / `unpaid` sales.
- **Creating clients or modifying products/prices/stock** — ERP-only: unsupported by the `/bot/*` API.
- **Incoming warehouse receipts, transfers, or returns** — V2: separate ERP workflows.
- **Per-worker ERP authentication (only a default-salesperson mapping exists)** — V2: ERP records *Telegram bot* as `createdBy`.
- **Voice message transcription or photo/waybill OCR** — V2: V1 handles text messages only.
- **Persistent database (PostgreSQL/Redis) for pending drafts** — Deferred unless Azure container restarts require surviving across multi-hour pending confirmations.

## Open Questions

None — all V1 specification questions are resolved (`SPEC.md` approved).
