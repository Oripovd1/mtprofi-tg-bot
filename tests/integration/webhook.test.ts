import type { AddressInfo } from 'node:net';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { createBot } from '../../src/bot/bot.js';
import type { ErpClient } from '../../src/erp/client.js';
import type { ReleaseExtractor } from '../../src/parser/extractor.js';
import type { ResolveRequest } from '../../src/parser/resolver.js';
import { createWebhookRequestHandler, createWebhookServer } from '../../src/server.js';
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
  function createTestHandler(
    options: { extractGate?: Promise<void>; timeoutMs?: number; failingSend?: boolean } = {},
  ) {
    const erp: ErpClient = {
      getClients: vi.fn(),
      getProducts: vi.fn(),
      getSalespeople: vi.fn(),
      createSale: vi.fn(),
    };
    const casualChat = {
      isWarehouseRelease: false,
      clientQuery: null,
      salespersonQuery: null,
      saleDate: null,
      deliveryAddress: null,
      notes: null,
      items: [],
    };
    const extractor: ReleaseExtractor = {
      extract: vi.fn(async () => {
        await options.extractGate;
        // A release without items makes the bot reply, which is where the send can fail.
        return options.failingSend ? { ...casualChat, isWarehouseRelease: true } : casualChat;
      }),
    };
    const bot = createBot({
      token: 'test-token',
      allowedGroupIds: [-1001234567890],
      tz: 'Asia/Tashkent',
      erp,
      extractor,
      store: new InMemoryPendingSaleStore(),
      resolver: {
        resolve: vi.fn(async (r: ResolveRequest) => ({
          clientIds: r.clients.map((c) => c.id),
          productIds: r.productQueries.map(() => r.products.map((p) => p.id)),
        })),
      },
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
    if (options.failingSend) {
      bot.api.config.use(
        async () =>
          ({
            ok: false,
            error_code: 400,
            description: 'Bad Request: message to be replied not found',
          }) as never,
      );
    }

    const serverOptions = {
      bot,
      secretToken: 'my-secret-token',
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    };
    const handler = createWebhookRequestHandler(serverOptions);

    return { handler, extractor, serverOptions };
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

  const casualUpdate = JSON.stringify({
    update_id: 2,
    message: {
      message_id: 11,
      date: 1733350000,
      chat: { id: -1001234567890, type: 'supergroup', title: 'Warehouse' },
      from: { id: 101, is_bot: false, first_name: 'Worker' },
      text: 'Salom',
    },
  });

  it('answers 200 when an update outlasts the webhook timeout and keeps processing it', async () => {
    let openGate!: () => void;
    const extractGate = new Promise<void>((resolve) => {
      openGate = resolve;
    });
    const { handler, extractor } = createTestHandler({ extractGate, timeoutMs: 20 });

    const res = await dispatch(handler, {
      method: 'POST',
      url: '/webhook/telegram',
      headers: {
        'content-type': 'application/json',
        'x-telegram-bot-api-secret-token': 'my-secret-token',
      },
      body: casualUpdate,
    });

    // Telegram got its 200 while the extractor is still blocked: no redelivery, no crash.
    expect(res.status).toBe(200);
    expect(extractor.extract).toHaveBeenCalledTimes(1);
    openGate();
    await expect(vi.mocked(extractor.extract).mock.results[0]?.value).resolves.toMatchObject({
      isWarehouseRelease: false,
    });
  });

  const loggedError = {
    level: 'error',
    event: 'bot_unhandled_error',
    updateId: 2,
    chatId: -1001234567890,
    error: expect.stringContaining('message to be replied not found'),
  };

  it('answers 200 and logs when a Telegram send fails inside a handler', async () => {
    const { handler } = createTestHandler({ failingSend: true });
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const res = await dispatch(handler, {
        method: 'POST',
        url: '/webhook/telegram',
        headers: {
          'content-type': 'application/json',
          'x-telegram-bot-api-secret-token': 'my-secret-token',
        },
        body: casualUpdate,
      });

      expect(res.status).toBe(200);
      expect(errorLog).toHaveBeenCalledTimes(1);
      expect(JSON.parse(String(errorLog.mock.calls[0]?.[0]))).toEqual(loggedError);
    } finally {
      errorLog.mockRestore();
    }
  });

  it('logs, without an unhandled rejection, a handler that fails after the timeout', async () => {
    let openGate!: () => void;
    const extractGate = new Promise<void>((resolve) => {
      openGate = resolve;
    });
    const { handler } = createTestHandler({ extractGate, timeoutMs: 20, failingSend: true });
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const res = await dispatch(handler, {
        method: 'POST',
        url: '/webhook/telegram',
        headers: {
          'content-type': 'application/json',
          'x-telegram-bot-api-secret-token': 'my-secret-token',
        },
        body: casualUpdate,
      });
      expect(res.status).toBe(200);
      expect(errorLog).not.toHaveBeenCalled();

      openGate();
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(unhandled).not.toHaveBeenCalled();
      expect(errorLog).toHaveBeenCalledTimes(1);
      expect(JSON.parse(String(errorLog.mock.calls[0]?.[0]))).toEqual(loggedError);
    } finally {
      process.off('unhandledRejection', unhandled);
      errorLog.mockRestore();
    }
  });

  it('answers 500 instead of crashing when the webhook handler rejects', async () => {
    const { serverOptions } = createTestHandler();
    const server = createWebhookServer(serverOptions);
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const { port } = server.address() as AddressInfo;
      const res = await fetch(`http://127.0.0.1:${port}/webhook/telegram`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-telegram-bot-api-secret-token': 'my-secret-token',
        },
        body: '{not json',
      });
      expect(res.status).toBe(500);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(unhandled).not.toHaveBeenCalled();
      expect(errorLog).toHaveBeenCalledWith(expect.stringContaining('webhook_handler_failed'));
    } finally {
      process.off('unhandledRejection', unhandled);
      errorLog.mockRestore();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('drives a release from HTTP POST /webhook/telegram through Confirm to POST /bot/sales', async () => {
    const sale = {
      id: 318,
      number: 'SAL-2026-0042',
      status: 'created' as const,
      isPaid: false,
      saleDate: '2026-12-05',
      total: '500000.00',
      client: { id: 12, name: 'Aziz Karimov', companyName: null },
      createdBy: { id: 77, email: 'bot@mtprofi.uz' },
      salesperson: { id: 4, email: 'sardor@mtprofi.uz' },
      createdAt: '2026-12-05T09:15:02.000Z',
      paymentMethod: 'cash' as const,
      deliveryAddress: null,
      notes: null,
      items: [],
    };
    const erp: ErpClient = {
      getClients: vi.fn().mockResolvedValue({
        items: [{ id: 12, name: 'Aziz Karimov', companyName: null, phone: null, address: null }],
        total: 1,
      }),
      getProducts: vi.fn().mockResolvedValue({
        items: [
          {
            id: 57,
            name: 'Milk powder 26%',
            sku: 'MP-26',
            manufacturer: null,
            unit: null,
            packSize: null,
            packPrice: null,
            price: '50000.00',
          },
        ],
        total: 1,
      }),
      getSalespeople: vi.fn().mockResolvedValue([{ id: 4, email: 'sardor@mtprofi.uz' }]),
      createSale: vi.fn().mockResolvedValue({ sale, created: true }),
    };
    const extractor: ReleaseExtractor = {
      extract: vi.fn().mockResolvedValue({
        isWarehouseRelease: true,
        clientQuery: 'Aziz Karimov',
        salespersonQuery: 'Sardor',
        saleDate: '2026-12-05',
        deliveryAddress: null,
        notes: null,
        paymentNote: null,
        items: [
          { productQuery: 'MP-26', quantity: 10, unit: 'kg', unitPrice: null, priceUnit: null },
        ],
      }),
    };
    const bot = createBot({
      token: 'test-token',
      allowedGroupIds: [-1001234567890],
      tz: 'Asia/Tashkent',
      erp,
      extractor,
      store: new InMemoryPendingSaleStore(),
      resolver: {
        resolve: vi.fn(async (r: ResolveRequest) => ({
          clientIds: r.clients.map((c) => c.id),
          productIds: r.productQueries.map(() => r.products.map((p) => p.id)),
        })),
      },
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
    const apiCalls: Array<{ method: string; payload: Record<string, unknown> }> = [];
    bot.api.config.use(async (_prev, method, payload) => {
      apiCalls.push({ method, payload: payload as Record<string, unknown> });
      if (method === 'sendMessage') {
        return {
          ok: true,
          result: {
            message_id: 3000,
            date: 1733350000,
            chat: { id: -1001234567890, type: 'supergroup' },
            text: 'summary',
          },
        } as never;
      }
      return { ok: true, result: true } as never;
    });
    const handler = createWebhookRequestHandler({ bot, secretToken: 'my-secret-token' });
    const post = (update: unknown) =>
      dispatch(handler, {
        method: 'POST',
        url: '/webhook/telegram',
        headers: {
          'content-type': 'application/json',
          'x-telegram-bot-api-secret-token': 'my-secret-token',
        },
        body: JSON.stringify(update),
      });

    const releaseRes = await post({
      update_id: 100,
      message: {
        message_id: 4521,
        date: 1733350000,
        chat: { id: -1001234567890, type: 'supergroup', title: 'Warehouse' },
        from: { id: 101, is_bot: false, first_name: 'Worker' },
        text: 'Aziz Karimovga 10 ta MP-26 ketdi, sotuvchi Sardor',
      },
    });
    expect(releaseRes.status).toBe(200);
    const summary = apiCalls.find((c) => c.method === 'sendMessage');
    const keyboard = summary?.payload.reply_markup as {
      inline_keyboard: Array<Array<{ callback_data: string }>>;
    };
    const confirmData = keyboard.inline_keyboard[0]![0]!.callback_data;
    expect(confirmData).toMatch(/^ok:/);
    expect(erp.createSale).not.toHaveBeenCalled();

    const confirmRes = await post({
      update_id: 101,
      callback_query: {
        id: 'cb-1',
        from: { id: 202, is_bot: false, first_name: 'Dilshod' },
        chat_instance: 'ci-1',
        message: {
          message_id: 3000,
          date: 1733350000,
          chat: { id: -1001234567890, type: 'supergroup', title: 'Warehouse' },
          text: 'summary',
        },
        data: confirmData,
      },
    });

    expect(confirmRes.status).toBe(200);
    expect(erp.createSale).toHaveBeenCalledTimes(1);
    expect(erp.createSale).toHaveBeenCalledWith(
      expect.objectContaining({ releaseKey: '-1001234567890:4521', paymentMethod: 'cash' }),
    );
    const edit = apiCalls.find((c) => c.method === 'editMessageText');
    expect(String(edit?.payload.text)).toContain('SAL-2026-0042');
  });
});
