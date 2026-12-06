import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { webhookCallback, type Bot } from 'grammy';

export interface WebhookServerOptions {
  bot: Bot;
  secretToken: string;
  webhookPath?: string;
}

export type WebhookRequestHandler = (req: IncomingMessage, res: ServerResponse) => Promise<void>;

/**
 * Creates a Node HTTP request handler serving `GET /health` and `POST /webhook/telegram`.
 */
export function createWebhookRequestHandler(options: WebhookServerOptions): WebhookRequestHandler {
  const webhookPath = options.webhookPath ?? '/webhook/telegram';
  const handleTelegramWebhook = webhookCallback(options.bot, 'http', {
    secretToken: options.secretToken,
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
    void handler(req, res);
  });
}
