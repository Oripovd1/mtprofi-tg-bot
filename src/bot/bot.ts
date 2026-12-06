import { Bot } from 'grammy';
import type { ErpClient } from '../erp/client.js';
import type { ReleaseExtractor } from '../parser/extractor.js';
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
  onError?: (error: unknown) => void;
}

/**
 * Builds the configured grammY Bot scoped strictly to `allowedGroupIds`.
 * Note: callers using webhook mode must `await bot.init()` before serving requests.
 */
export function createBot(options: CreateBotOptions): Bot {
  const bot = new Bot(options.token);
  const allowedSet = new Set(options.allowedGroupIds);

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
    }),
  );

  bot.on(
    'callback_query:data',
    createCallbackHandler({
      erp: options.erp,
      store: options.store,
    }),
  );

  bot.catch((err) => {
    if (options.onError) {
      options.onError(err.error);
      return;
    }
    console.error(
      JSON.stringify({
        level: 'error',
        event: 'bot_unhandled_error',
        updateId: err.ctx.update.update_id,
        error: err.error instanceof Error ? err.error.message : String(err.error),
      }),
    );
  });

  return bot;
}
