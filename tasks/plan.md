# Implementation Plan: MTProfi Warehouse Sale Telegram Bot — V1

Source spec: [SPEC.md](../SPEC.md)
API contract: [telegram-bot-api-guide.md](../telegram-bot-api-guide.md)

## Overview

We are building `mtprofi-tg-bot`, a standalone TypeScript/Node.js HTTPS webhook service using `grammY` and Azure OpenAI to turn unstructured Uzbek (Latin and Cyrillic) warehouse-release messages in an authorized Telegram group into confirmed cash sales in the Milk Tex Profi Nest.js ERP. The implementation builds bottom-up from config and ERP HTTP client foundations, through Uzbek LLM extraction and catalog matching, to stateful confirmation/clarification handlers and the Azure HTTPS webhook server.

## Architecture Decisions

- **ESM TypeScript + `pnpm` + `zod`:** Strict TypeScript (`strict: true`, `noUncheckedIndexedAccess: true`) with `zod` validation at every external boundary (`process.env`, Azure OpenAI JSON output, and Nest.js ERP `/bot/*` responses/errors).
- **Dependency-injected core:** Handlers accept interfaces/instances for `ErpClient`, `ReleaseExtractor`, and `PendingSaleStore`, allowing full `grammY` update integration tests in `vitest` with zero live Telegram, Azure OpenAI, or ERP network calls.
- **Deterministic `releaseKey` + local lock:** Each release draft uses `releaseKey = "<chatId>:<messageId>"` (`[A-Za-z0-9:_-]`, <= 64 chars) plus an in-memory confirm lock with 24h TTL (`minReplicas: 1` in Azure). `201 Created` and `200 OK` from `POST /bot/sales` are treated identically as recorded sales, and `5xx`/network errors retry using the same `releaseKey`.
- **Fixed V1 business defaults:** `paymentMethod` is always `"cash"`, `saleDate` defaults to today in `Asia/Tashkent` (`UTC+5`), `deliveryAddress` is omitted unless extracted, and missing `salesperson` triggers a reply prompt in the group asking for the salesperson's name before **Confirm / Cancel** is shown.
- **HTTPS webhook server:** Lightweight Node `http` server exposing `POST /webhook/telegram` (verifying `X-Telegram-Bot-Api-Secret-Token` via `grammY`'s `webhookCallback`) and `GET /health` for Azure readiness/liveness probes.

## Task List

### Phase 1: Foundation
- [x] Task 1: Initialize `pnpm` TypeScript workspace, tooling, and Zod env config
- [x] Task 2: Implement ERP Zod types, formatting helpers, and `/bot/*` HTTP client

### Checkpoint: Foundation
- [x] `pnpm typecheck`, `pnpm lint`, `pnpm test`, and `pnpm build` pass

### Phase 2: Extraction & Matching
- [x] Task 3: Build Azure OpenAI Uzbek release classifier & extractor
- [x] Task 4: Implement catalog matcher (clients, products, salespeople) & Uzbek formatters

### Checkpoint: Extraction & Matching
- [x] `pnpm typecheck`, `pnpm lint`, and `pnpm test` pass with unit coverage for extraction, matching, and error codes

### Phase 3: Bot Flows & Webhook Server
- [x] Task 5: Build in-memory pending-draft store with 24h TTL and confirm lock
- [x] Task 6: Implement group message, missing-salesperson reply, and candidate-selection handlers
- [x] Task 7: Implement Confirm/Cancel sale creation and HTTPS webhook entrypoint

### Checkpoint: Complete
- [x] `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm build`, and `pnpm test -- --coverage` (>= 85% on core modules) pass
- [x] Ready for review and deployment configuration

## Risks and Mitigations

| Risk | Impact | Mitigation |
|------|--------|------------|
| Uzbek Latin/Cyrillic spelling mismatches against ERP catalog names | Medium | Normalize Latin/Cyrillic Uzbek tokens in `matcher.ts` and offer top-N inline quick-pick buttons when ambiguous |
| `/bot/salespeople` returns emails only (no display names) | Medium | Match extracted name against email local-part (`sardor@…`), support fuzzy/prefix match, and show email selection buttons if >1 match |
| Double-tap or network timeout during `POST /bot/sales` | High | Acquire local in-memory confirm lock before POST, retry 5xx/network with identical `releaseKey`, and treat `200` + `201` identically |
| Azure container restart loses in-memory pending drafts | Low | Run with `minReplicas: 1`; expired/missing callback drafts reply politely in Uzbek asking to resend |
| Product has `price: null` in ERP | Medium | Pre-check `product.price !== null` during resolution and refuse before showing Confirm; still handle `409 product_no_price` if price is removed before Confirm |

## Open Questions

None — all V1 specification questions are resolved.
