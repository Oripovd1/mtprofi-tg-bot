# Design: handle the group's real message format

Status: design approved in chat on 2026-12-24; this document awaits review.
Extends `SPEC.md`. Where the two differ, this document applies once reviewed.

## Problem

Real messages (`sample-messages.md`) differ from what V1 expects:

- They state bank transfer or card payment, unit prices, and quantities in pieces (`шт`).
- They use nicknames (`Пена`, `ЗЦМ`) that the ERP search, which matches name and SKU only, cannot find.
- Clients are written in Cyrillic; ERP client names are Latin.
- Most do not name a salesperson. Some lines have no quantity (`Куфит300 26.500`).

## 1. Reading the message (first model call)

No ERP data is sent in this call. The prompt describes the format below and includes examples
with invented client names. A message in this shape is a release even without a word like "sold".

| In the message | Read as |
|---|---|
| `23.12.2026` | `saleDate` `2026-12-23`, even if it is not today |
| First line after the date | `clientQuery` |
| `Бекзодни клиенти` | `salespersonQuery` `Бекзод` |
| `26.500`, `470 000`, `48 000 сум/кг` | `unitPrice` 26500, 470000, 48000 |
| `300кг` / `3шт` | `quantity` 300 `kg` / 3 `pcs` |
| `Куфит300 26.500` | `productQuery` `Куфит300`, `unitPrice` 26500, `quantity` null |
| `Перечисление`, `Пули нахт`, `картамга ташади` | `paymentNote`, verbatim |
| `Отгрузил …`, `Доставка …`, cash kept for expenses | `notes`, never salesperson or address |

`ExtractedRelease` changes:

- Release: add `paymentNote: string | null`.
- Item: `quantity` becomes nullable; add `unit: 'kg' | 'pcs' | null`, `unitPrice: number | null`,
  `priceUnit: 'kg' | 'pcs' | null` (only when written next to the price).

`paymentMethod` sent to the ERP stays `cash`.

## 2. Matching (second model call)

1. Search the ERP as now. A normalised exact match on name, SKU or company name is used directly.
2. Match remaining products in code: by the nickname glossary, or by consecutive whole words of
   the catalog name, ignoring spaces, Cyrillic/Latin, ю/u and х/h.
3. For the product and client queries still unmatched, make one resolver call. It receives
   the queries, the full product catalog and client list (paged, 100 per page; only the lists
   needed), and the nickname glossary.
4. The resolver returns up to 8 candidate IDs per query. IDs not in the supplied lists are dropped.
   For products, one candidate is selected, several give buttons, none gives the existing
   "not found" reply. A client from the resolver is always a button someone has to tap.

Glossary: `Пена`, `До дойка` = Oxy Foam; `ЗЦМ` = Евролак Грин; `Кислота` = Clean SW;
`Щелоч`, `Щелочной` = Supper Clean AW or Star Clean AW; `50х` = Effective Barrier 50x;
`Йод 25и` = Barrier 25i; `Биотин Хефе` = Лир Биотин Актив Хефе.

A product with `price: null` still blocks Confirm.

Sending ERP client names to the Azure OpenAI deployment was approved.

## 3. Quantities

The ERP sells every product by kg.

- `kg`: sent as written.
- `pcs`: `quantity × packSize`.
- No quantity, no unit, or `pcs` for a product without `packSize`: the bot asks, one item at a time.
  The reply is a number with an optional `кг`/`kg` or `шт`/`dona`; a bare number means kg.
  A comma is a decimal separator; a dot or space before exactly three digits separates thousands.
  An unreadable reply is asked again.
- A reply to a quantity prompt fills only the product that prompt asked for. If it is already
  filled, the bot says so and changes nothing.
- For a product without `packSize` the bot asks for kg only.

Order of questions: client, product, quantity, salesperson, then Confirm.

## 4. Prices and discounts

The message price is per `priceUnit`; if not written, per the item's `unit`; if that is also
missing, per kg. This is fixed from the original message; a quantity reply does not change it.
A kg price is compared with `price`; a piece price with `price × packSize` (no ERP price if
either is null), never `packPrice`, because the ERP charges `price` per kg.

| Case | Result |
|---|---|
| Message states a discount | Use it; do not calculate one |
| Message price lower, difference ≤ 20% | `discountPct = (1 − message / ERP) × 100`, 2 decimals |
| Message price lower, difference > 20% | No discount, ⚠️ |
| Message price higher | No discount, ⚠️ |
| Equal or no message price | No discount |

Rounding can leave the ERP line total up to 0.005% away from the message.

## 5. Salesperson

1. Name in the message. If it matches no salesperson, ask; do not fall back.
2. Otherwise the poster, from `TELEGRAM_SALESPERSONS=<telegram user id>:<erp email>,…` (optional
   setting). An email that is not in `/bot/salespeople` is ignored.
3. Otherwise ask.

## 6. Summary, notes and duplicates

- The summary shows the chat wording beside each ERP product, the piece-to-kg conversion, message
  price against ERP price, discount or ⚠️, and the payment wording.
- Sale `notes` contain the extracted notes, the payment wording and the message prices.
- If a draft that was not cancelled has the same client, sale date, products and quantities, the
  summary shows a ⚠️. Confirm stays available. The check uses the in-memory store, so a restart
  clears it.

## 7. Errors and safety

- A failed resolver call gives the existing "couldn't parse" reply and creates no draft.
- Confirm tap, group allowlist, `releaseKey` and retry rules are unchanged.

## 8. Testing and docs

- Tests first, using the sample formats with invented client names. No live Telegram, Azure or ERP.
- Cover: nullable quantity and new fields, resolver ID filtering, piece conversion, each price row,
  quantity replies, salesperson order, duplicate warning.
- Update `SPEC.md`, `.env.example`, `README.md`; add `docs/decisions/004-*.md`.
- No new dependencies.

## Not proven by tests

- How well the live model reads and matches the samples; needs a trial in a test group.
- Whether the live ERP has these clients and prices for cleaning products. The seed data has no
  prices for them, and the local ERP token was rejected, so live data was not checked.
