# ADR-003: In-Memory Draft Store Paired with ERP `releaseKey` Idempotency

## Status

Accepted

## Date

2026-12-05

## Context

Between parsing a worker's Telegram message and someone in the group tapping **Confirm** (or replying with a salesperson's name), the bot must retain the resolved draft. At the same time, rapid double-taps on **Confirm** or transient `5xx`/network timeouts on `POST /bot/sales` must never create duplicate sales in the ERP.

## Decision

1. Store pending drafts in memory ([InMemoryPendingSaleStore](../../src/state/pending-sales.ts)) with a configurable TTL (`DRAFT_TTL_HOURS`, default `24` hours), running as a single always-on replica (`minReplicas: 1`) in Azure for V1.
2. Use a deterministic `releaseKey` formatted as `<chatId>:<messageId>` on every `POST /bot/sales` attempt, combined with a local in-memory `confirming` lock (`acquireConfirmLock` / `releaseConfirmLock`).
3. Treat HTTP `201 Created` and `200 OK` identically as recorded sales, and retry `5xx`/network errors with the same `releaseKey`.

## Alternatives Considered

### Redis or PostgreSQL for pending draft state
- **Pros:** Survives container restarts and allows horizontal scaling across multiple replicas.
- **Cons:** Adds external database/cache provisioning, connection management, and schema/serialization overhead before V1 usage patterns are validated.
- **Rejected:** Deferred in [SPEC.md](../../SPEC.md); can be swapped behind the `PendingSaleStore` interface in V2 if multi-replica scaling is needed.

### Random UUID per `POST /bot/sales` call
- **Pros:** Simple per-request generation.
- **Cons:** Retrying after a network timeout or double-tap could create duplicate ERP sales.
- **Rejected:** `<chatId>:<messageId>` satisfies the ERP `releaseKey` contract (`1–64` chars from `[A-Za-z0-9:_-]`) and guarantees ERP-side idempotency across retries.

## Consequences

- Azure hosting must keep `minReplicas: 1` (no scale-to-zero or multi-replica load balancing for V1).
- If the container restarts while a draft is awaiting confirmation, tapping the stale **Confirm** button replies in Uzbek that the draft expired and asks the worker to resend the message.
- Draft IDs use 6 random bytes encoded as 8-char `base64url` strings so inline `callback_data` payloads (`ok:<id>`, `pr:<id>:<idx>:<productId>`) stay safely below Telegram's 64-byte limit.
