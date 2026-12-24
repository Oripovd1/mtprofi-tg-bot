# ADR-004: Second Model Call to Match Chat Names Against the ERP Catalog

## Status

Accepted

## Date

2026-12-24

## Context

The ERP's `/bot/clients` and `/bot/products` search matches names and SKUs only. The group writes products by nickname and often writes clients and products in Cyrillic, while ERP client names are Latin. Search and transliteration alone leave many of these unmatched.

## Decision

1. Search the ERP first. A normalised exact match (name or company name for clients; name, SKU or ID for products) is used directly.
2. For the names in a release that have no exact match, make one second Azure OpenAI call ([AzureOpenAiCatalogResolver](../../src/parser/resolver.ts)) with those names and the full client and/or product list, only the lists needed.
3. Drop any returned ID that is not in the supplied lists and keep at most 8 per name. One candidate is selected, several give buttons, none gives the "not found" reply.

The message extraction call still receives no ERP data.

## Alternatives Considered

- **Send the lists in the first call:** one call, but every message, including casual chat, would carry the client list and catalog.
- **A nickname table:** predictable, but someone has to maintain it for every new nickname, spelling and client.

## Consequences

- One extra model call for a release with unmatched names. If it fails, the bot replies that it could not parse the message and creates no draft.
- ERP client names and company names are sent to the Azure OpenAI deployment (approved).
- The product nickname glossary lives in the system prompt in `resolver.ts`; changing it needs a code change and a deploy.
- How well the model matches is not proven by tests and needs a trial in a test group.
