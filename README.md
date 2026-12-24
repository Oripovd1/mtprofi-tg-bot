# mtprofi-tg-bot

Telegram group bot for the Milk Tex Profi Nest.js ERP. It monitors authorized Telegram groups, filters out casual chat, extracts outgoing warehouse releases written in Uzbek (Latin and Cyrillic) via Azure OpenAI, resolves clients/products/salespeople against the ERP `/bot/*` API, and creates cash sales after an explicit **Confirm** tap in the group.

## Quick Start

1. **Prerequisites:** Node.js `>=20` LTS and `pnpm`.
2. **Install dependencies:**
   ```bash
   pnpm install
   ```
3. **Configure environment variables:**
   ```bash
   cp .env.example .env
   ```
   Fill in all required values in `.env` (never commit `.env`):
   - `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `ALLOWED_GROUP_IDS` (comma-separated Telegram group IDs)
   - `ERP_API_BASE_URL` (e.g. `https://api.<domain>/api/v1`), `ERP_API_TOKEN`
   - `AZURE_OPENAI_ENDPOINT`, `AZURE_OPENAI_API_KEY`, `AZURE_OPENAI_DEPLOYMENT`, `AZURE_OPENAI_API_VERSION`
   - `PORT` (default `3000`), `TZ` (default `Asia/Tashkent`), `DRAFT_TTL_HOURS` (default `24`)
   - `TELEGRAM_SALESPERSONS` (optional, `<telegram user id>:<erp email>,...`): the default salesperson for releases a person posts without naming one. To find a user ID, have that person message [@userinfobot](https://t.me/userinfobot), which replies with their numeric ID. The email must be one the ERP lists as a salesperson.
4. **Verify locally:**
   ```bash
   pnpm typecheck && pnpm lint && pnpm format:check && pnpm test --coverage
   ```
5. **Build & run:**
   ```bash
   pnpm build
   pnpm start
   ```
   Expose HTTPS in Azure (`minReplicas: 1`, since V1 pending drafts live in memory) and register Telegram's webhook to `POST https://<your-host>/webhook/telegram` with `secret_token` matching `TELEGRAM_WEBHOOK_SECRET`. Health checks are served at `GET /health` (`200 {"ok":true}`). CI/CD, one-time Azure setup, and rollback are described in [docs/deployment.md](docs/deployment.md).

## Commands

| Command | Description |
|---------|-------------|
| `pnpm dev` | Run `src/index.ts` in watch mode via `tsx` |
| `pnpm build` | Compile TypeScript into `dist/` |
| `pnpm start` | Run compiled `dist/index.js` |
| `pnpm typecheck` | Run `tsc --noEmit` |
| `pnpm test` | Run Vitest unit and integration suite |
| `pnpm test --coverage` | Run tests with v8 coverage report |
| `pnpm lint` | Run ESLint across project files |
| `pnpm format` | Format files with Prettier |
| `pnpm format:check` | Check Prettier formatting |

## Architecture

```text
src/
├── index.ts                 # Startup wiring, bot.init(), HTTP server, graceful shutdown
├── server.ts                # HTTP webhook handler (POST /webhook/telegram, GET /health)
├── config/env.ts            # Zod-validated environment configuration
├── parser/
│   ├── schema.ts            # ExtractedRelease Zod schema
│   ├── extractor.ts         # Azure OpenAI strict json_schema classifier/extractor
│   └── resolver.ts          # Second model call: match unmatched names to ERP records
├── erp/
│   ├── types.ts             # Zod schemas matching telegram-bot-api-guide.md
│   ├── format.ts            # 2-decimal string formatting, Asia/Tashkent dates, releaseKey
│   ├── client.ts            # /bot/* HTTP client (Bearer auth, X-Requested-With, retries)
│   ├── matcher.ts           # Uzbek Latin/Cyrillic matching for clients, products, salespeople
│   ├── pricing.ts           # Piece-to-kg conversion, price discounts, quantity replies
│   └── catalog.ts           # Fetch every page of a client or product list
├── state/
│   └── pending-sales.ts     # In-memory 24h TTL draft store & Confirm lock
└── bot/
    ├── bot.ts               # grammY setup, ALLOWED_GROUP_IDS filter, error boundary
    ├── prompts.ts           # Multi-step clarification & Confirm/Cancel keyboard builder
    ├── formatters.ts        # Uzbek HTML summaries and ERP error code messages
    └── handlers/
        ├── message.ts       # Group release messages + quantity and salesperson replies
        └── callback.ts      # Inline selection, Confirm (POST /bot/sales), and Cancel
```

### Related Documentation

- [SPEC.md](./SPEC.md) — V1 functional specification, boundaries, and success criteria
- [telegram-bot-api-guide.md](./telegram-bot-api-guide.md) — Nest.js ERP `/bot/*` API contract
- [Statement of Intent](./docs/intent/warehouse-sale-bot.md) — Confirmed project intent
- [ADR-001](./docs/decisions/001-standalone-typescript-webhook-service.md) — Standalone TypeScript `grammY` HTTPS webhook service
- [ADR-002](./docs/decisions/002-azure-openai-uzbek-extraction.md) — Azure OpenAI Uzbek extraction & fixed cash defaults
- [ADR-003](./docs/decisions/003-in-memory-drafts-and-release-key-idempotency.md) — In-memory draft store & `releaseKey` idempotency
- [ADR-004](./docs/decisions/004-second-model-call-for-catalog-matching.md) — Second model call for catalog matching
- [tasks/plan.md](./tasks/plan.md) & [tasks/todo.md](./tasks/todo.md) — V1 implementation plan and task breakdown
