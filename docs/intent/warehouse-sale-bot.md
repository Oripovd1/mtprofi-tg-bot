# Warehouse Sale Telegram Bot — Statement of Intent

- **Date:** 2026-12-04
- **Repository:** `mtprofi-tg-bot`

## Confirmed Intent

- **Outcome:** A Telegram group bot that listens to unstructured Uzbek/Russian warehouse-release messages, matches items/customers against the Nest.js ERP, and posts a new sale after a one-tap **Confirm / Cancel** check in the group.
- **User:** Warehouse workers and staff in the authorized Telegram group (anyone in the group can send release messages and tap Confirm or Cancel).
- **Why now:** Workers already report outgoing goods in Telegram chat, and manually re-entering those releases into the ERP is slow and error-prone.
- **Success:** Casual group chat is ignored, real release messages are parsed accurately (with quick clarification if a product/customer is ambiguous), and confirmed releases create valid sales in the ERP within seconds.
- **Constraint:** Standalone TypeScript/Node.js (`grammY` + LLM parsing) service hosted in Azure, authenticating via a service token against the existing Nest.js ERP REST API.
- **Out of scope:** Editing or deleting already-created ERP sales from Telegram, handling incoming stock/returns, per-worker ERP login, and open public multi-group SaaS support.
