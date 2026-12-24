# ADR-004: Second Model Call to Match Chat Names Against the ERP Catalog

## Status

Accepted

## Date

2026-12-24

## Context

The ERP's `/bot/clients` and `/bot/products` search matches names and SKUs only. The group writes products by nickname and often writes clients and products in Cyrillic, while ERP client names are Latin. Search and transliteration alone leave many of these unmatched.

## Decision

1. Search the ERP first. A normalised exact match (name or company name for clients; name, SKU or ID for products) is used directly.
2. Products with no exact match are matched in code ([catalogProductMatches](../../src/erp/matcher.ts)): by the nickname table, or by consecutive whole words of the catalog name, ignoring spaces, Cyrillic/Latin, ю/u and х/h.
3. For the names still unmatched, make one second Azure OpenAI call ([AzureOpenAiCatalogResolver](../../src/parser/resolver.ts)) with those names and the full client and/or product list, only the lists needed.
4. Drop any returned ID that is not in the supplied lists and keep at most 8 per name. For products, one candidate is selected, several give buttons, none gives the "not found" reply. A client picked by the model is always shown as a button to tap, even if it is the only one.

The message extraction call still receives no ERP data.

## Alternatives Considered

- **Send the lists in the first call:** one call, but every message, including casual chat, would carry the client list and catalog.
- **Leave nicknames and partial names to the model:** no table to maintain, but `gpt-4.1-nano` against the live catalog answered `Oxy Foam` for `Куфит плюс` and for every nickname asked in one batch, and picked an unrelated client.

## Consequences

- One extra model call for a release with names that code cannot match. If it fails, the bot replies that it could not parse the message and creates no draft.
- ERP client names and company names are sent to the Azure OpenAI deployment (approved).
- A new nickname is added to `PRODUCT_NICKNAMES` in `matcher.ts` (also sent to the model); it needs a code change and a deploy.
- A client that is not matched exactly costs one extra tap.
- How well the model matches the remaining names is not proven by tests and needs a trial in a test group.
