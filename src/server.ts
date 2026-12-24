import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { webhookCallback, type Bot } from 'grammy';

export interface WebhookServerOptions {
  bot: Bot;
  secretToken: string;
  webhookPath?: string;
  /** How long Telegram waits for our answer before we reply 200 anyway. Default 10s. */
  timeoutMs?: number;
}

export type WebhookRequestHandler = (req: IncomingMessage, res: ServerResponse) => Promise<void>;

/**
 * Creates a Node HTTP request handler serving `GET /health` and `POST /webhook/telegram`.
 */
export function createWebhookRequestHandler(options: WebhookServerOptions): WebhookRequestHandler {
  const webhookPath = options.webhookPath ?? '/webhook/telegram';
  // Extraction plus ERP lookups can take longer than Telegram's patience. On timeout we answer
  // 200 and let the update keep running: 'throw' would make Telegram redeliver the update and
  // reject the request promise. Handler errors are contained by the middleware in createBot.
  const handleTelegramWebhook = webhookCallback(options.bot, 'http', {
    secretToken: options.secretToken,
    onTimeout: 'return',
    timeoutMilliseconds: options.timeoutMs ?? 10_000,
  });

  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const pathname = (req.url ?? '/').split('?')[0];

    if (req.method === 'GET' && pathname === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (req.method === 'POST' && pathname === webhookPath) {
      await handleTelegramWebhook(req, res);
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'not_found' }));
  };
}

export function createWebhookServer(options: WebhookServerOptions): Server {
  const handler = createWebhookRequestHandler(options);
  return createServer((req, res) => {
    handler(req, res).catch((error: unknown) => {
      // A rejected request must never become an unhandled rejection: Node would exit.
      console.error(
        JSON.stringify({
          level: 'error',
          event: 'webhook_handler_failed',
          error: error instanceof Error ? error.message : String(error),
        }),
      );
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
      }
      res.end(JSON.stringify({ error: 'internal_error' }));
    });
  });
}
