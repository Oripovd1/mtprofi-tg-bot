# ERP Bot API — integration guide

What the Telegram bot can do in the Milk Tex Profi ERP, and exactly how to call it. It covers four calls: look up products, clients and salespeople, and record a confirmed warehouse release as a sale.

## Overview

Warehouse workers report released goods in a Telegram group. The bot reads the report, asks the group to **Confirm**, and then records the release in the ERP as a **sale**.

- A sale the bot creates starts as **created** and **unpaid**. Stock does not move until a sales approver approves it in the ERP.
- After that, staff edit, approve, cancel and mark the sale paid in the ERP like any other sale. The bot cannot do any of that.
- The bot **cannot** create clients, change products, prices or stock, or read warehouse counts, payroll, users or roles.
- The sales list shows the *Telegram bot* as the sale's creator. The ERP does not record which Telegram user confirmed the sale or which message it came from.
- The ERP never pushes anything to the bot. The bot only calls the ERP.

## Calling the API

| What | Value |
|---|---|
| Base URL | `https://api.<domain>/api/v1`. We send you the exact host together with the token. Every path below is under it. |
| Auth | `Authorization: Bearer <token>` on **every** request. No cookies; this is server-to-server. |
| Writes | `POST /bot/sales` also needs the header `X-Requested-With: mtprofi`. Without it you get `403 not_allowed`. |
| Body | JSON, `Content-Type: application/json` |
| Success | `{ "data": … }` |
| Numbers | Money, quantities and percents are **strings with up to 2 decimals**, e.g. `"12.50"`, both in requests and in responses. IDs are integers. |
| Dates | `YYYY-MM-DD` |

> **The token.** Our developers send the token to one named person on your team over a private channel, never in a group chat or a repository. Store it as a secret. A missing, wrong or revoked token gets `401` and nothing happens. If the token leaks, tell us: we revoke it, it stops working on the very next request, and we send a new one. Only one token is active at a time.

## Recommended flow

1. Parse the release message: client, salesperson, products and quantities.
2. Resolve each name to an ID: `GET /bot/clients?search=`, `GET /bot/products?search=`, and `GET /bot/salespeople` (match by email).
3. Show the summary in the group with **Confirm / Cancel** buttons. Those buttons are part of your bot; the ERP has nothing to do with them.
4. On Confirm, call `POST /bot/sales` with a `releaseKey` unique to that release. We recommend `<chatId>:<messageId>`.
5. Reply in the group with the sale `number` (e.g. `SAL-2026-0042`). On a refusal, explain it using `code` and `params` (see [Errors](#errors)).

## `GET /bot/products`

Active products only, ordered by ID.

| Query | Meaning |
|---|---|
| `search` | Optional. Part of the name or SKU, case-insensitive. A number also matches the product with that ID. `%` and `_` are matched literally. |
| `page` | Default 1 |
| `pageSize` | Default 20, max 100 |

```json
{ "data": { "items": [ {
  "id": 57, "name": "Milk powder 26%", "sku": "MP-26",
  "manufacturer": { "id": 3, "name": "…" },
  "unit": { "id": 1, "code": "kg", "name": "kg" },
  "packSize": "25.00", "packPrice": "1250000.00",
  "price": "50000.00"
} ], "total": 1 } }
```

`price` is the price a sale line would use right now. `price: null` means the product has no current price, and a sale that includes it is refused with `product_no_price`.

## `GET /bot/clients`

Search by part of the client's name or company name, case-insensitive. Same `search`, `page` and `pageSize` as products. Ordered by name.

```json
{ "data": { "items": [ {
  "id": 12, "name": "Aziz Karimov", "companyName": "Karimov Foods",
  "phone": "+998 90 …", "address": "Tashkent, …"
} ], "total": 1 } }
```

The bot never creates clients. A client the search does not find has to be added by staff in the ERP first.

## `GET /bot/salespeople`

Everyone allowed to sell. This list is not paged. Staff are identified **by email only**; no names are returned.

```json
{ "data": [ { "id": 4, "email": "sardor@…" }, { "id": 9, "email": "malika@…" } ] }
```

## `POST /bot/sales`

Headers: `Authorization: Bearer …`, `X-Requested-With: mtprofi`, `Content-Type: application/json`.

```json
{
  "releaseKey": "-1001234567890:4521",
  "clientId": 12,
  "salespersonId": 4,
  "saleDate": "2026-12-04",
  "paymentMethod": "cash",
  "deliveryAddress": "Tashkent, Chilonzor 5",
  "notes": "Released by warehouse, gate 2",
  "items": [
    { "productId": 57, "quantity": "10.00" },
    { "productId": 61, "quantity": "2.50", "discountPct": "5.00" }
  ]
}
```

| Field | Rules |
|---|---|
| `releaseKey` | Required. 1–64 characters from `A–Z a–z 0–9 : _ -`. One per release, and **the same on every retry** of that release. |
| `clientId` | Required. An existing client. |
| `salespersonId` | Required. Someone from `/bot/salespeople`. |
| `saleDate` | Required, `YYYY-MM-DD`. |
| `paymentMethod` | Required: `cash`, `bank_transfer` or `card`. |
| `deliveryAddress` | Optional. **Leave it out** to use the client's address. Send `null` or `""` for no address. |
| `notes` | Optional. |
| `items` | 1 to 200 lines. A product may appear more than once. `quantity` must be > 0. `discountPct` is 0–100 and defaults to `"0.00"`. Both are strings with at most 2 decimals. |

Prices come from the ERP's current price list; anything you send about prices, status, the sale number or the paid flag is ignored.

**201 Created** for a new sale, **200 OK** when the `releaseKey` was already used (see [Retries](#retries-and-double-taps)):

```json
{ "data": {
  "id": 318, "number": "SAL-2026-0042", "status": "created", "isPaid": false,
  "saleDate": "2026-12-04", "total": "617500.00",
  "client": { "id": 12, "name": "Aziz Karimov", "companyName": "Karimov Foods" },
  "createdBy": { "id": 77, "email": "…" },
  "salesperson": { "id": 4, "email": "sardor@…" },
  "createdAt": "2026-12-04T09:15:02.000Z",
  "paymentMethod": "cash", "deliveryAddress": "Tashkent, Chilonzor 5", "notes": "…",
  "items": [ { "id": 901, "productId": 57, "quantity": "10.00",
    "unitPrice": "50000.00", "packSize": "25.00", "packPrice": "1250000.00",
    "discountPct": "0.00", "lineTotal": "500000.00",
    "product": { "id": 57, "name": "Milk powder 26%", "sku": "MP-26", "isActive": true,
      "manufacturer": { "id": 3, "name": "…" }, "unit": { "id": 1, "code": "kg", "name": "kg" } } } ]
} }
```

## Retries and double taps

**Always retry with the same `releaseKey`.** If a `releaseKey` has already created a sale, the API answers `200` with *that* sale, as it stands now, and creates nothing new. Stock is not touched again.

- This holds for a double tap on Confirm, two requests at the same moment, a timeout followed by a retry, and a retry after our server restarts.
- If a request fails or times out, retry it with the same key. The sale is either fully created or not created at all, and the retry tells you which.
- A refused request (any 4xx) uses up nothing. Fix the body and send it again with the same key, and you get `201`.
- Once a key has created a sale, a different body under that key changes nothing: you always get the first sale back. Use a new key for a new release.
- A **malformed** body is still `400`, even with a used key.
- Every GET is safe to retry.

Treat `201` and `200` the same way: in both cases the release is recorded. `200` only tells you this was a repeat.

## Errors

An error body looks like `{ "statusCode", "message", "error", "code"?, "params"? }`. **Choose what to tell the group from `code`**, never from `message`, whose wording may change. When a sale is refused, nothing is saved.

| Status | `code` | Meaning | `params` |
|---|---|---|---|
| 400 | `invalid_input` | Bad field, bad `releaseKey`, no items, or more than 200 items. `message` names the field. | — |
| 401 | *none* | Token missing, wrong or revoked. | — |
| 403 | `not_allowed` | `X-Requested-With: mtprofi` missing on the POST. | — |
| 404 | `client_not_found` | The client doesn't exist (for example, it was deleted after the lookup). | — |
| 404 | `user_not_found` | The salesperson doesn't exist. | — |
| 404 | `product_not_found` | One or more products don't exist. | `{ productIds }` |
| 409 | `product_inactive` | One or more products were deactivated. | `{ productIds }` |
| 409 | `product_no_price` | One or more products have no current price. | `{ productIds }` |
| 409 | `salesperson_not_seller` | That person is no longer allowed to sell. | `{ salesperson: { id, email } }` |
| 409 | `sale_numbers_exhausted` | The year's sale numbers have run out. Contact us. | — |

A 5xx or a network error means: retry with the same `releaseKey`.

## Types at a glance

```text
BotProduct  { id, name, sku|null, manufacturer {id,name}|null, unit {id,code,name}|null,
              packSize|null, packPrice|null, price|null }
BotClient   { id, name, companyName|null, phone|null, address|null }
Salesperson { id, email }
BotSaleLine { productId, quantity, discountPct? }
BotSale     { id, number, status: created|approved|canceled, isPaid, saleDate, total,
              client {id,name,companyName}, createdBy {id,email}, salesperson {id,email},
              createdAt, paymentMethod, deliveryAddress|null, notes|null, items[] }
Paginated<T> { items: T[], total }
```

On a bot sale, `createdBy` is the ERP's service account: its `email` is the label `Telegram bot`, not an email address.

---

Questions about the API: contact the ERP development team. The bot's own messages, buttons and group behaviour are up to you.
