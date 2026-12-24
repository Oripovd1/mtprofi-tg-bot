import { Bot } from 'grammy';
import type { ErpClient } from '../erp/client.js';
import type { ReleaseExtractor } from '../parser/extractor.js';
import type { CatalogResolver } from '../parser/resolver.js';
import type { PendingSaleStore } from '../state/pending-sales.js';
import { createCallbackHandler } from './handlers/callback.js';
import { createMessageHandler } from './handlers/message.js';

export interface CreateBotOptions {
  token: string;
  allowedGroupIds: readonly number[];
  tz: string;
  erp: ErpClient;
  extractor: ReleaseExtractor;
  store: PendingSaleStore;
  resolver: CatalogResolver;
  salespersonByTelegramId?: ReadonlyMap<number, string>;
  onError?: (error: unknown) => void;
}

/**
 * Builds the configured grammY Bot scoped strictly to `allowedGroupIds`.
 * Note: callers using webhook mode must `await bot.init()` before serving requests.
 */
export function createBot(options: CreateBotOptions): Bot {
  const bot = new Bot(options.token);
  const allowedSet = new Set(options.allowedGroupIds);

  // Must stay first. `bot.catch` only runs for long polling, so in webhook mode a rejected
  // handleUpdate would make Telegram redeliver the update, or crash the process after a timeout.
  bot.use(async (ctx, next) => {
    try {
      await next();
    } catch (error) {
      if (options.onError) {
        options.onError(error);
        return;
      }
      console.error(
        JSON.stringify({
          level: 'error',
          event: 'bot_unhandled_error',
          updateId: ctx.update.update_id,
          chatId: ctx.chat?.id,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  });

  bot.use(async (ctx, next) => {
    const chatId = ctx.chat?.id;
    if (chatId === undefined || !allowedSet.has(chatId)) {
      return;
    }
    await next();
  });

  bot.on(
    'message:text',
    createMessageHandler({
      tz: options.tz,
      erp: options.erp,
      extractor: options.extractor,
      store: options.store,
      resolver: options.resolver,
      salespersonByTelegramId: options.salespersonByTelegramId ?? new Map(),
    }),
  );

  bot.on(
    'callback_query:data',
    createCallbackHandler({
      erp: options.erp,
      store: options.store,
    }),
  );

  return bot;
}
