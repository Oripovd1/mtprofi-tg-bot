import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { createBot } from '../../src/bot/bot.js';
import type { ErpClient } from '../../src/erp/client.js';
import type { ReleaseExtractor } from '../../src/parser/extractor.js';
import { createWebhookRequestHandler } from '../../src/server.js';
import { InMemoryPendingSaleStore } from '../../src/state/pending-sales.js';

interface CapturedResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

async function dispatch(
  handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>,
  options: {
    method: string;
    url: string;
    headers?: Record<string, string>;
    body?: string;
  },
): Promise<CapturedResponse> {
  const req = Readable.from(options.body ? [Buffer.from(options.body)] : []) as IncomingMessage;
  req.method = options.method;
  req.url = options.url;
  req.headers = options.headers ?? {};

  let status = 200;
  let headers: Record<string, string | string[] | undefined> = {};
  const chunks: Buffer[] = [];
  let finished!: () => void;
  const done = new Promise<void>((resolve) => {
    finished = resolve;
  });

  const res = {
    headersSent: false,
    writeHead(code: number, hdrs?: Record<string, string | string[] | undefined>) {
      status = code;
      if (hdrs) {
        headers = { ...headers, ...hdrs };
      }
      this.headersSent = true;
      return this;
    },
    setHeader(name: string, value: string | string[]) {
      headers[name.toLowerCase()] = value;
    },
    write(chunk: string | Buffer) {
      chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
      return true;
    },
    end(chunk?: string | Buffer) {
      if (chunk) {
        chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
      }
      finished();
      return this;
    },
  } as unknown as ServerResponse;

  await handler(req, res);
  await done;

  return {
    status,
    headers,
    body: Buffer.concat(chunks).toString('utf8'),
  };
}

describe('HTTPS webhook handler', () => {
  function createTestHandler() {
    const erp: ErpClient = {
      getClients: vi.fn(),
      getProducts: vi.fn(),
      getSalespeople: vi.fn(),
      createSale: vi.fn(),
    };
    const extractor: ReleaseExtractor = {
      extract: vi.fn().mockResolvedValue({
        isWarehouseRelease: false,
        clientQuery: null,
        salespersonQuery: null,
        saleDate: null,
        deliveryAddress: null,
        notes: null,
        items: [],
      }),
    };
    const bot = createBot({
      token: 'test-token',
      allowedGroupIds: [-1001234567890],
      tz: 'Asia/Tashkent',
      erp,
      extractor,
      store: new InMemoryPendingSaleStore(),
    });
    bot.botInfo = {
      id: 999999,
      is_bot: true,
      first_name: 'MTProfiBot',
      username: 'mtprofi_bot',
      can_join_groups: true,
      can_read_all_group_messages: true,
      supports_inline_queries: false,
      can_connect_to_business: false,
      has_main_web_app: false,
    };

    const handler = createWebhookRequestHandler({
      bot,
      secretToken: 'my-secret-token',
    });

    return { handler, extractor };
  }

  it('responds 200 on GET /health, 404 on unknown routes, 401 on wrong secret, and 200 on valid update', async () => {
    const { handler, extractor } = createTestHandler();

    const healthRes = await dispatch(handler, { method: 'GET', url: '/health' });
    expect(healthRes.status).toBe(200);
    expect(JSON.parse(healthRes.body)).toEqual({ ok: true });

    const notFoundRes = await dispatch(handler, { method: 'GET', url: '/unknown' });
    expect(notFoundRes.status).toBe(404);

    const updatePayload = JSON.stringify({
      update_id: 1,
      message: {
        message_id: 10,
        date: 1733350000,
        chat: { id: -1001234567890, type: 'supergroup', title: 'Warehouse' },
        from: { id: 101, is_bot: false, first_name: 'Worker' },
        text: 'Salom',
      },
    });

    const badSecretRes = await dispatch(handler, {
      method: 'POST',
      url: '/webhook/telegram',
      headers: {
        'content-type': 'application/json',
        'x-telegram-bot-api-secret-token': 'wrong-secret',
      },
      body: updatePayload,
    });
    expect(badSecretRes.status).toBe(401);
    expect(extractor.extract).not.toHaveBeenCalled();

    const goodRes = await dispatch(handler, {
      method: 'POST',
      url: '/webhook/telegram',
      headers: {
        'content-type': 'application/json',
        'x-telegram-bot-api-secret-token': 'my-secret-token',
      },
      body: updatePayload,
    });
    expect(goodRes.status).toBe(200);
    expect(extractor.extract).toHaveBeenCalledWith('Salom', expect.any(Object));
  });
});
