import type { Update } from 'grammy/types';
import { describe, expect, it, vi } from 'vitest';
import { createBot } from '../../src/bot/bot.js';
import type { ErpClient } from '../../src/erp/client.js';
import type { ReleaseExtractor } from '../../src/parser/extractor.js';
import type { ResolveRequest } from '../../src/parser/resolver.js';
import { InMemoryPendingSaleStore } from '../../src/state/pending-sales.js';

interface RecordedApiCall {
  method: string;
  payload: Record<string, unknown>;
}

function createTestBot(overrides: {
  allowedGroupIds?: number[];
  erp?: Partial<ErpClient>;
  extractor?: Partial<ReleaseExtractor>;
}) {
  const apiCalls: RecordedApiCall[] = [];
  let nextMsgId = 1000;

  const erp: ErpClient = {
    getClients: vi.fn().mockResolvedValue({
      items: [
        {
          id: 12,
          name: 'Aziz Karimov',
          companyName: 'Karimov Foods',
          phone: null,
          address: null,
        },
      ],
      total: 1,
    }),
    getProducts: vi.fn().mockResolvedValue({
      items: [
        {
          id: 57,
          name: 'Milk powder 26%',
          sku: 'MP-26',
          manufacturer: null,
          unit: { id: 1, code: 'kg', name: 'kg' },
          packSize: '25.00',
          packPrice: '1250000.00',
          price: '50000.00',
        },
      ],
      total: 1,
    }),
    getSalespeople: vi.fn().mockResolvedValue([{ id: 4, email: 'sardor@mtprofi.uz' }]),
    createSale: vi.fn(),
    ...overrides.erp,
  };

  const extractor: ReleaseExtractor = {
    extract: vi.fn().mockResolvedValue({
      isWarehouseRelease: true,
      clientQuery: 'Aziz Karimov',
      salespersonQuery: 'Sardor',
      saleDate: null,
      deliveryAddress: null,
      notes: null,
      paymentNote: null,
      items: [
        { productQuery: 'MP-26', quantity: 10, unit: 'kg', unitPrice: null, priceUnit: null },
      ],
    }),
    ...overrides.extractor,
  };

  const store = new InMemoryPendingSaleStore();
  const bot = createBot({
    token: 'test-token',
    allowedGroupIds: overrides.allowedGroupIds ?? [-1001234567890],
    tz: 'Asia/Tashkent',
    erp,
    extractor,
    store,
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

  bot.api.config.use(async (_prev, method, payload) => {
    apiCalls.push({ method, payload: payload as Record<string, unknown> });
    if (method === 'sendMessage') {
      const msgId = nextMsgId++;
      return {
        ok: true,
        result: {
          message_id: msgId,
          date: 1733350000,
          chat: { id: (payload as { chat_id: number }).chat_id, type: 'supergroup' },
          text: (payload as { text: string }).text,
        },
      } as never;
    }
    return { ok: true, result: true } as never;
  });

  return { bot, erp, extractor, store, apiCalls };
}

function makeGroupMessageUpdate(
  text: string,
  overrides: { chatId?: number; messageId?: number; replyToMessageId?: number } = {},
): Update {
  return {
    update_id: 1,
    message: {
      message_id: overrides.messageId ?? 42,
      date: 1733350000,
      chat: { id: overrides.chatId ?? -1001234567890, type: 'supergroup', title: 'Warehouse' },
      from: { id: 101, is_bot: false, first_name: 'Worker' },
      text,
      ...(overrides.replyToMessageId !== undefined
        ? {
            reply_to_message: {
              message_id: overrides.replyToMessageId,
              date: 1733350000,
              chat: {
                id: overrides.chatId ?? -1001234567890,
                type: 'supergroup',
                title: 'Warehouse',
              },
              from: { id: 999999, is_bot: true, first_name: 'MTProfiBot' },
              text: 'Sotuvchi ismini yozing',
            },
          }
        : {}),
    },
  };
}

describe('Bot message & selection flow', () => {
  it('ignores messages from unauthorized chats with zero LLM or ERP calls', async () => {
    const { bot, erp, extractor, apiCalls } = createTestBot({});

    await bot.handleUpdate(makeGroupMessageUpdate('Azizga 10 ta MP-26 ketdi', { chatId: -100999 }));

    expect(extractor.extract).not.toHaveBeenCalled();
    expect(erp.getClients).not.toHaveBeenCalled();
    expect(apiCalls).toHaveLength(0);
  });

  it('ignores casual Uzbek chat silently', async () => {
    const { bot, erp, apiCalls } = createTestBot({
      extractor: {
        extract: vi.fn().mockResolvedValue({
          isWarehouseRelease: false,
          clientQuery: null,
          salespersonQuery: null,
          saleDate: null,
          deliveryAddress: null,
          notes: null,
          items: [],
        }),
      },
    });

    await bot.handleUpdate(makeGroupMessageUpdate('Assalomu alaykum hammaga'));

    expect(erp.getClients).not.toHaveBeenCalled();
    expect(apiCalls).toHaveLength(0);
  });

  it('asks for salesperson name when omitted, then resolves reply to Confirm/Cancel summary', async () => {
    const { bot, extractor, apiCalls } = createTestBot({
      extractor: {
        extract: vi.fn().mockResolvedValue({
          isWarehouseRelease: true,
          clientQuery: 'Aziz Karimov',
          salespersonQuery: null,
          saleDate: null,
          deliveryAddress: null,
          notes: null,
          paymentNote: null,
          items: [
            { productQuery: 'MP-26', quantity: 10, unit: 'kg', unitPrice: null, priceUnit: null },
          ],
        }),
      },
    });

    await bot.handleUpdate(
      makeGroupMessageUpdate('Aziz Karimovga 10 ta MP-26 ketdi', { messageId: 42 }),
    );

    expect(apiCalls).toHaveLength(1);
    expect(apiCalls[0]?.method).toBe('sendMessage');
    expect(String(apiCalls[0]?.payload.text)).toContain('Sotuvchi');
    expect(apiCalls[0]?.payload.reply_parameters).toEqual({
      message_id: 42,
      allow_sending_without_reply: true,
    });

    // Worker replies to prompt message 1000 with salesperson name
    await bot.handleUpdate(
      makeGroupMessageUpdate('Сардор', { messageId: 43, replyToMessageId: 1000 }),
    );

    // Reply should not re-run LLM extractor
    expect(extractor.extract).toHaveBeenCalledTimes(1);
    expect(apiCalls).toHaveLength(2);
    expect(String(apiCalls[1]?.payload.text)).toContain('sardor@mtprofi.uz');
    expect(String(apiCalls[1]?.payload.text)).toContain('Naqd');
    const keyboard = (
      apiCalls[1]?.payload.reply_markup as {
        inline_keyboard: Array<Array<{ callback_data: string }>>;
      }
    ).inline_keyboard;
    expect(keyboard[0]?.[0]?.callback_data).toMatch(/^ok:/);
    expect(keyboard[0]?.[1]?.callback_data).toMatch(/^no:/);
  });

  it('refuses unpriced product (price: null) without showing Confirm button', async () => {
    const { bot, apiCalls } = createTestBot({
      erp: {
        getProducts: vi.fn().mockResolvedValue({
          items: [
            {
              id: 58,
              name: 'Milk powder 1.5%',
              sku: 'MP-15',
              manufacturer: null,
              unit: { id: 1, code: 'kg', name: 'kg' },
              packSize: null,
              packPrice: null,
              price: null,
            },
          ],
          total: 1,
        }),
      },
    });

    await bot.handleUpdate(makeGroupMessageUpdate('Azizga 5 ta MP-15 ketdi, sotuvchi Sardor'));

    expect(apiCalls).toHaveLength(1);
    expect(String(apiCalls[0]?.payload.text)).toContain('narx');
    expect(apiCalls[0]?.payload.reply_markup).toBeUndefined();
  });

  it('shows quick-pick buttons for ambiguous client and advances to summary when picked', async () => {
    const { bot, apiCalls } = createTestBot({
      extractor: {
        extract: vi.fn().mockResolvedValue({
          isWarehouseRelease: true,
          clientQuery: 'Aziz',
          salespersonQuery: 'Sardor',
          saleDate: null,
          deliveryAddress: null,
          notes: null,
          paymentNote: null,
          items: [
            { productQuery: 'MP-26', quantity: 10, unit: 'kg', unitPrice: null, priceUnit: null },
          ],
        }),
      },
      erp: {
        getClients: vi.fn().mockResolvedValue({
          items: [
            {
              id: 12,
              name: 'Aziz Karimov',
              companyName: 'Karimov Foods',
              phone: null,
              address: null,
            },
            { id: 15, name: 'Azizbek Tursunov', companyName: null, phone: null, address: null },
          ],
          total: 2,
        }),
      },
    });

    await bot.handleUpdate(makeGroupMessageUpdate('Azizga 10 ta MP-26 ketdi, sotuvchi Sardor'));

    expect(apiCalls).toHaveLength(1);
    const markup = apiCalls[0]?.payload.reply_markup as {
      inline_keyboard: Array<Array<{ text: string; callback_data: string }>>;
    };
    const pickCallback = markup.inline_keyboard[0]?.[0]?.callback_data;
    expect(pickCallback).toMatch(/^cl:/);

    await bot.handleUpdate({
      update_id: 2,
      callback_query: {
        id: 'cb-1',
        from: { id: 101, is_bot: false, first_name: 'Worker' },
        chat_instance: 'ci-1',
        message: {
          message_id: 1000,
          date: 1733350000,
          chat: { id: -1001234567890, type: 'supergroup', title: 'Warehouse' },
          text: 'Mijozni tanlang',
        },
        data: pickCallback,
      },
    });

    expect(apiCalls.some((c) => c.method === 'editMessageText')).toBe(true);
    const editCall = apiCalls.find((c) => c.method === 'editMessageText');
    expect(String(editCall?.payload.text)).toContain('Aziz Karimov');
    const confirmMarkup = editCall?.payload.reply_markup as {
      inline_keyboard: Array<Array<{ callback_data: string }>>;
    };
    expect(confirmMarkup.inline_keyboard[0]?.[0]?.callback_data).toMatch(/^ok:/);
  });

  it('handles missing client, missing product, missing items, and Cyrillic fallback search', async () => {
    const getClients = vi
      .fn()
      .mockResolvedValueOnce({ items: [], total: 0 })
      .mockResolvedValueOnce({
        items: [{ id: 12, name: 'Aziz Karimov', companyName: null, phone: null, address: null }],
        total: 1,
      });

    const { bot, apiCalls } = createTestBot({
      extractor: {
        extract: vi
          .fn()
          .mockResolvedValueOnce({
            isWarehouseRelease: true,
            clientQuery: 'Азиз Каримов',
            salespersonQuery: 'Sardor',
            saleDate: null,
            deliveryAddress: null,
            notes: null,
            paymentNote: null,
            items: [
              { productQuery: 'MP-26', quantity: 2, unit: 'kg', unitPrice: null, priceUnit: null },
            ],
          })
          .mockResolvedValueOnce({
            isWarehouseRelease: true,
            clientQuery: null,
            salespersonQuery: null,
            saleDate: null,
            deliveryAddress: null,
            notes: null,
            paymentNote: null,
            items: [
              { productQuery: 'MP-26', quantity: 2, unit: 'kg', unitPrice: null, priceUnit: null },
            ],
          })
          .mockResolvedValueOnce({
            isWarehouseRelease: true,
            clientQuery: 'Aziz Karimov',
            salespersonQuery: null,
            saleDate: null,
            deliveryAddress: null,
            notes: null,
            items: [],
          }),
      },
      erp: { getClients },
    });

    await bot.handleUpdate(makeGroupMessageUpdate('Азиз Каримовга 2 та MP-26', { messageId: 101 }));
    expect(getClients).toHaveBeenCalledTimes(2);
    expect(String(apiCalls[0]?.payload.text)).toContain('Aziz Karimov');

    await bot.handleUpdate(makeGroupMessageUpdate('2 ta MP-26 ketdi', { messageId: 102 }));
    expect(String(apiCalls[1]?.payload.text)).toContain('Mijoz nomi');

    await bot.handleUpdate(makeGroupMessageUpdate('Azizga mol ketdi', { messageId: 103 }));
    expect(String(apiCalls[2]?.payload.text)).toContain('mahsulot');
  });

  it('re-prompts when salesperson reply is not found, then resolves on retry', async () => {
    const { bot, apiCalls } = createTestBot({
      extractor: {
        extract: vi.fn().mockResolvedValue({
          isWarehouseRelease: true,
          clientQuery: 'Aziz Karimov',
          salespersonQuery: null,
          saleDate: null,
          deliveryAddress: null,
          notes: null,
          paymentNote: null,
          items: [
            { productQuery: 'MP-26', quantity: 1, unit: 'kg', unitPrice: null, priceUnit: null },
          ],
        }),
      },
    });

    await bot.handleUpdate(makeGroupMessageUpdate('Azizga 1 ta MP-26', { messageId: 201 }));
    await bot.handleUpdate(
      makeGroupMessageUpdate('Nomalum', { messageId: 202, replyToMessageId: 1000 }),
    );
    expect(String(apiCalls[1]?.payload.text)).toContain('topilmadi');

    await bot.handleUpdate(
      makeGroupMessageUpdate('Sardor', { messageId: 203, replyToMessageId: 1001 }),
    );
    expect(String(apiCalls[2]?.payload.text)).toContain('sardor@mtprofi.uz');
  });

  it('replies cleanly when client or product is not found or extractor throws', async () => {
    const { bot, apiCalls } = createTestBot({
      extractor: {
        extract: vi
          .fn()
          .mockRejectedValueOnce(new Error('LLM timeout'))
          .mockResolvedValue({
            isWarehouseRelease: true,
            clientQuery: 'Unknown Client',
            salespersonQuery: 'Sardor',
            saleDate: null,
            deliveryAddress: null,
            notes: null,
            paymentNote: null,
            items: [
              {
                productQuery: 'Unknown Product',
                quantity: 1,
                unit: 'kg',
                unitPrice: null,
                priceUnit: null,
              },
            ],
          }),
      },
      erp: {
        getClients: vi.fn().mockResolvedValue({ items: [], total: 0 }),
      },
    });

    await bot.handleUpdate(makeGroupMessageUpdate('Azizga 1 ta', { messageId: 301 }));
    expect(String(apiCalls[0]?.payload.text)).toContain('tahlil qilishda xatolik');
    expect(apiCalls[0]?.payload.reply_parameters).toEqual({
      message_id: 301,
      allow_sending_without_reply: true,
    });

    await bot.handleUpdate(makeGroupMessageUpdate('Unknown Clientga 1 ta', { messageId: 302 }));
    expect(String(apiCalls[1]?.payload.text)).toContain('topilmadi');
    expect(String(apiCalls[1]?.payload.text)).not.toContain('ERP');
  });

  it('reports missing product and handles ERP errors during catalog lookup', async () => {
    const { bot, apiCalls } = createTestBot({
      erp: {
        getProducts: vi
          .fn()
          .mockResolvedValueOnce({ items: [], total: 0 })
          .mockResolvedValueOnce({ items: [], total: 0 })
          .mockRejectedValueOnce(new Error('Network down')),
      },
    });

    await bot.handleUpdate(makeGroupMessageUpdate('Azizga 1 ta MissingProd', { messageId: 401 }));
    expect(String(apiCalls[0]?.payload.text)).toContain('topilmadi');
    expect(String(apiCalls[0]?.payload.text)).not.toContain('ERP');

    await bot.handleUpdate(makeGroupMessageUpdate('Azizga 1 ta MP-26', { messageId: 402 }));
    expect(String(apiCalls[1]?.payload.text)).toContain('xatolik');
  });
});
