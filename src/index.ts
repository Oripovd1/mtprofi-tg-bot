import { createBot } from './bot/bot.js';
import { loadEnv } from './config/env.js';
import { HttpErpClient } from './erp/client.js';
import { AzureOpenAiReleaseExtractor } from './parser/extractor.js';
import { AzureOpenAiCatalogResolver } from './parser/resolver.js';
import { createWebhookServer } from './server.js';
import { InMemoryPendingSaleStore } from './state/pending-sales.js';

async function main(): Promise<void> {
  const config = loadEnv();

  const erp = new HttpErpClient({
    baseUrl: config.erpApiBaseUrl,
    token: config.erpApiToken,
  });

  const extractor = new AzureOpenAiReleaseExtractor({
    endpoint: config.azureOpenAiEndpoint,
    apiKey: config.azureOpenAiApiKey,
    apiVersion: config.azureOpenAiApiVersion,
    deployment: config.azureOpenAiDeployment,
  });

  const resolver = new AzureOpenAiCatalogResolver({
    endpoint: config.azureOpenAiEndpoint,
    apiKey: config.azureOpenAiApiKey,
    apiVersion: config.azureOpenAiApiVersion,
    deployment: config.azureOpenAiDeployment,
  });

  const store = new InMemoryPendingSaleStore({
    ttlMs: config.draftTtlMs,
  });

  const bot = createBot({
    token: config.telegramBotToken,
    allowedGroupIds: config.allowedGroupIds,
    tz: config.tz,
    erp,
    extractor,
    store,
    resolver,
    salespersonByTelegramId: config.salespersonByTelegramId,
  });

  await bot.init();

  const server = createWebhookServer({
    bot,
    secretToken: config.telegramWebhookSecret,
  });

  server.listen(config.port, () => {
    console.log(
      JSON.stringify({
        level: 'info',
        event: 'server_started',
        port: config.port,
        botUsername: bot.botInfo.username,
        allowedGroups: config.allowedGroupIds.length,
      }),
    );
  });

  const shutdown = (signal: string) => {
    console.log(JSON.stringify({ level: 'info', event: 'shutdown', signal }));
    server.close((error) => {
      if (error) {
        console.error(
          JSON.stringify({ level: 'error', event: 'shutdown_error', error: error.message }),
        );
        process.exit(1);
      }
      process.exit(0);
    });
  };

  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((error) => {
  console.error(
    JSON.stringify({
      level: 'fatal',
      event: 'startup_failed',
      error: error instanceof Error ? error.message : String(error),
    }),
  );
  process.exit(1);
});
