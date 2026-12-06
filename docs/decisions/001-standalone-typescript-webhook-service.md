# ADR-001: Standalone TypeScript `grammY` HTTPS Webhook Service

## Status

Accepted

## Date

2026-12-05

## Context

The Milk Tex Profi ERP is built in Nest.js and hosted in Azure, exposing four bot-specific endpoints (`/bot/products`, `/bot/clients`, `/bot/salespeople`, `POST /bot/sales`) documented in [telegram-bot-api-guide.md](../../telegram-bot-api-guide.md). We needed to choose the bot's runtime, Telegram framework, deployment boundary, and update delivery mode for Azure hosting.

## Decision

Build `mtprofi-tg-bot` as a standalone Node.js (`>=20`) TypeScript service managed with `pnpm`, using `grammY` behind an HTTPS webhook endpoint (`POST /webhook/telegram` with `X-Telegram-Bot-Api-Secret-Token` verification and `GET /health`), communicating with the ERP strictly over HTTP REST.

## Alternatives Considered

### Embed the bot inside the Nest.js ERP repository
- **Pros:** Single deployment unit and shared TypeScript types.
- **Cons:** Couples Telegram webhook/LLM dependencies and release cadence to core ERP deployments, and diverges from the ERP team's token-based `/bot/*` integration boundary.
- **Rejected:** Keeping the bot standalone isolates failures, credentials, and LLM prompt iteration from the core ERP.

### Python (`aiogram`) service
- **Pros:** Strong Telegram ecosystem.
- **Cons:** Introduces a second language and toolchain alongside a TypeScript/Nest.js team.
- **Rejected:** TypeScript on Node.js keeps one shared language, Zod validation style, and `pnpm` workflow.

### Telegram long polling
- **Pros:** No public HTTPS ingress or secret-token configuration needed.
- **Cons:** Requires maintaining an outbound polling loop and careful lock coordination during Azure deploys where two instances can overlap briefly.
- **Rejected:** HTTPS webhook fits Azure App Service / Container Apps HTTP ingress directly and validates requests via Telegram's secret-token header.

## Consequences

- Requires `bot.init()` at startup so `bot.botInfo` is populated before `webhookCallback` processes incoming updates.
- Requires HTTPS termination in Azure and registering `https://<host>/webhook/telegram` with `TELEGRAM_WEBHOOK_SECRET`.
- All Telegram, ERP, and Azure OpenAI boundaries are dependency-injected, allowing full in-process `vitest` integration tests without live network calls.
