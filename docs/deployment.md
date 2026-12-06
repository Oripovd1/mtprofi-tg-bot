# Deployment

The bot runs as one always-on Azure Container App ([ADR-001](decisions/001-standalone-typescript-webhook-service.md), [ADR-003](decisions/003-in-memory-drafts-and-release-key-idempotency.md)). GitHub Actions builds and deploys it.

## Pipeline

| Workflow | Trigger | What it does |
|---|---|---|
| `.github/workflows/ci.yml` | PR to `main`, push to `main` | `quality`: typecheck, lint, format, tests with coverage, build, audit of production deps. `docker`: builds the image. On push to `main`, once both pass, it calls `deploy.yml` for that commit. |
| `.github/workflows/deploy.yml` | Called by CI, or run by hand | Logs in to Azure with OIDC (no stored credentials). Builds and pushes `<acr>.azurecr.io/mtprofi-tg-bot:<sha>` if that tag is missing. Points the Container App at the image with `--min-replicas 1 --max-replicas 1`, waits for the new revision to be ready, then checks `GET /health`. |

Deploys run one at a time (`deploy-production` concurrency group) inside the `production` GitHub environment.

## Rollback

Actions → **Deploy** → **Run workflow**, then set `image_tag` to the full 40-character SHA of the last good commit (`git log --format=%H`). A manual run only redeploys an image CI already pushed. It never rebuilds.

Each deploy restarts the bot, so pending drafts in memory are lost. A **Confirm** tap on a lost draft replies that the draft expired (ADR-003).

## One-time setup (resources already exist)

### Azure

1. **Container App:** single-revision mode, external HTTPS ingress on target port `3000`. Optionally add a liveness/readiness probe on `GET /health`.
2. **Registry pull:** the Container App pulls from the ACR, using a managed identity with `AcrPull` (`az containerapp registry set --identity system ...`).
3. **App settings:** store the values from `.env.example` on the Container App. Put the sensitive ones in as Container App secrets and reference them with `secretref:`: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `ERP_API_TOKEN`, `AZURE_OPENAI_API_KEY`. Plain env vars cover the rest. The pipeline never touches these values, and GitHub never sees them.
4. **Deploy identity:** an Entra app registration or user-assigned managed identity for GitHub, with:
   - Federated credential: issuer `https://token.actions.githubusercontent.com`, subject `repo:Oripovd1/mtprofi-tg-bot:environment:production`, audience `api://AzureADTokenExchange`.
   - Roles: `AcrPush` on the registry and `Contributor` on the Container App (or its resource group).

### GitHub

1. Create the **production** environment (Settings → Environments). Add required reviewers if deploys should wait for approval.
2. Add these **variables** on that environment or on the repository. They are identifiers, not secrets:

   | Variable | Value |
   |---|---|
   | `AZURE_CLIENT_ID` | Client ID of the deploy identity |
   | `AZURE_TENANT_ID` | Entra tenant ID |
   | `AZURE_SUBSCRIPTION_ID` | Subscription holding the resources |
   | `AZURE_RESOURCE_GROUP` | Resource group of the Container App |
   | `ACR_NAME` | Registry name (without `.azurecr.io`) |
   | `CONTAINER_APP_NAME` | Container App name |

3. Branch protection on `main`: require the `quality` and `docker` checks.

### Telegram webhook (once per host)

```bash
curl -sS "https://api.telegram.org/bot$TELEGRAM_BOT_TOKEN/setWebhook" \
  --data-urlencode "url=https://<container-app-fqdn>/webhook/telegram" \
  --data-urlencode "secret_token=$TELEGRAM_WEBHOOK_SECRET" \
  --data-urlencode 'allowed_updates=["message","callback_query"]'
```

## Known exception

CI ignores `GHSA-mrhx-c7xc-m3w5` (zod `<4.6.6`). Only zod 4 fixes it, and zod 4 is a breaking upgrade. Remove the `--ignore` in `ci.yml` after that upgrade.
