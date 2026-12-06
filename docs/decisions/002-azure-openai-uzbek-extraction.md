# ADR-002: Azure OpenAI Uzbek Extraction and Fixed Cash Defaults

## Status

Accepted

## Date

2026-12-05

## Context

Warehouse workers post unstructured goods-release messages in a shared Telegram group alongside normal chat. Workers write in Uzbek using both Latin and Cyrillic scripts (never English, and Russian was deferred from V1 to keep scope focused). Every confirmed sale sent to `POST /bot/sales` requires `clientId`, `salespersonId` (from `/bot/salespeople`, which returns emails only), `saleDate`, `paymentMethod`, and `items`.

## Decision

1. Use **Azure OpenAI** (`AzureOpenAI` client in `openai` SDK) with strict `json_schema` output (`ExtractedReleaseSchema`) to classify casual chat vs. warehouse releases and extract structured Uzbek (Latin & Cyrillic) fields.
2. Transliterate Uzbek Cyrillic to Latin in [src/erp/matcher.ts](../../src/erp/matcher.ts) when matching clients, products, and salesperson email local-parts (plus fallback catalog searches when Cyrillic queries return zero ERP hits).
3. Fix `paymentMethod` to `"cash"` for V1, default `saleDate` to today in `Asia/Tashkent` (`UTC+5`) when omitted, and prompt in the group via reply when a salesperson name is omitted.
4. Refuse confirmation up front when any matched product has `price: null` (matching the ERP's `409 product_no_price` rule).

## Alternatives Considered

### Regex / keyword rules without an LLM
- **Pros:** Zero external LLM cost or latency.
- **Cons:** Brittle on unstructured Uzbek chat, mixed Latin/Cyrillic spelling, Uzbek case suffixes (`-ga/-ka/-qa`), multi-item messages, and distinguishing casual chatter from real releases.
- **Rejected:** Would cause frequent misparses or force workers into rigid slash commands.

### Supporting Russian + non-cash payment methods in V1
- **Pros:** Covers more edge cases up front.
- **Cons:** Expands prompt complexity, ambiguity UI, and test surface for V1.
- **Rejected:** Deferred to V2 in [SPEC.md](../../SPEC.md); all V1 sales use `paymentMethod: "cash"`.

## Consequences

- Every release message incurs one Azure OpenAI chat completion call; casual chat stops immediately when `isWarehouseRelease` is `false`.
- Requires an Azure OpenAI deployment supporting `response_format: { type: "json_schema", json_schema: { strict: true } }`.
- Omitting a salesperson adds one fast reply round-trip in the Telegram group before **Confirm / Cancel** appears.
