import type { Update } from 'grammy/types';
import { describe, expect, it, vi } from 'vitest';
import { createBot } from '../../src/bot/bot.js';
import { ErpApiError, type ErpClient } from '../../src/erp/client.js';
import type { ReleaseExtractor } from '../../src/parser/extractor.js';
import type { ResolveRequest } from '../../src/parser/resolver.js';
import { InMemoryPendingSaleStore } from '../../src/state/pending-sales.js';

interface RecordedApiCall {
  method: string;
  payload: Record<string, unknown>;
}

function setupConfirmTest(
  overrides: {
    createSaleImpl?: ErpClient['createSale'];
    erp?: Partial<ErpClient>;
    extractor?: Partial<ReleaseExtractor>;
  } = {},
) {
  const apiCalls: RecordedApiCall[] = [];
  let nextMsgId = 2000;

  const defaultSale = {
    id: 318,
    number: 'SAL-2026-0042',
    status: 'created' as const,
    isPaid: false,
    saleDate: '2026-12-05',
    total: '475000.00',
    client: { id: 12, name: 'Aziz Karimov', companyName: 'Karimov Foods' },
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
      items: [
        { id: 12, name: 'Aziz Karimov', companyName: 'Karimov Foods', phone: null, address: null },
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
    createSale: vi.fn(
      overrides.createSaleImpl ?? (async () => ({ sale: defaultSale, created: true })),
    ),
    ...overrides.erp,
  };

  const extractor: ReleaseExtractor = {
    extract: vi.fn().mockResolvedValue({
      isWarehouseRelease: true,
      clientQuery: 'Aziz Karimov',
      salespersonQuery: 'Sardor',
      saleDate: '2026-12-05',
      deliveryAddress: null,
      notes: '2-darvoza',
      paymentNote: null,
      items: [
        {
          productQuery: 'MP-26',
          quantity: 10,
          unit: 'kg',
          unitPrice: null,
          priceUnit: null,
          discountPct: 5,
        },
      ],
    }),
    ...overrides.extractor,
  };

  const store = new InMemoryPendingSaleStore();
  const bot = createBot({
    token: 'test-token',
    allowedGroupIds: [-1001234567890],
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

  return { bot, erp, store, apiCalls, defaultSale };
}

function makeCallbackUpdate(callbackData: string, userId = 202, firstName = 'Dilshod'): Update {
  return {
    update_id: 10,
    callback_query: {
      id: `cb-${userId}-${callbackData}`,
      from: { id: userId, is_bot: false, first_name: firstName },
      chat_instance: 'ci-1',
      message: {
        message_id: 2000,
        date: 1733350000,
        chat: { id: -1001234567890, type: 'supergroup', title: 'Warehouse' },
        text: 'Summary',
      },
      data: callbackData,
    },
  };
}

describe('Bot Confirm & Cancel flow', () => {
  it('allows any group member to confirm, creates cash sale with releaseKey, and updates message', async () => {
    const { bot, erp, apiCalls } = setupConfirmTest();

    await bot.handleUpdate({
      update_id: 1,
      message: {
        message_id: 77,
        date: 1733350000,
        chat: { id: -1001234567890, type: 'supergroup', title: 'Warehouse' },
        from: { id: 101, is_bot: false, first_name: 'Worker' },
        text: 'Aziz Karimovga 10 ta MP-26 ketdi, sotuvchi Sardor',
      },
    });

    const markup = apiCalls[0]?.payload.reply_markup as {
      inline_keyboard: Array<Array<{ callback_data: string }>>;
    };
    const confirmData = markup.inline_keyboard[0]![0]!.callback_data;

    // Different group member (userId 202) taps Confirm
    await bot.handleUpdate(makeCallbackUpdate(confirmData, 202, 'Dilshod'));
    // Second tap is ignored (idempotency)
    await bot.handleUpdate(makeCallbackUpdate(confirmData, 203, 'Ali'));

    expect(erp.createSale).toHaveBeenCalledTimes(1);
    expect(erp.createSale).toHaveBeenCalledWith({
      releaseKey: '-1001234567890:77',
      clientId: 12,
      salespersonId: 4,
      saleDate: '2026-12-05',
      paymentMethod: 'cash',
      notes: '2-darvoza',
      items: [{ productId: 57, quantity: '10.00', discountPct: '5.00' }],
    });

    const editCall = apiCalls.find((c) => c.method === 'editMessageText');
    expect(String(editCall?.payload.text)).toContain('SAL-2026-0042');
    expect(String(editCall?.payload.text)).toContain('Dilshod');
    expect(JSON.stringify(apiCalls)).not.toContain('ERP');
  });

  it('reports the created sale, not an ERP error, when editing the summary fails', async () => {
    const { bot, erp, store, apiCalls } = setupConfirmTest();
    bot.api.config.use(async (prev, method, payload, signal) => {
      if (method === 'editMessageText') {
        return {
          ok: false,
          error_code: 400,
          description: 'Bad Request: message to edit not found',
        } as never;
      }
      return prev(method, payload, signal);
    });

    await bot.handleUpdate({
      update_id: 1,
      message: {
        message_id: 80,
        date: 1733350000,
        chat: { id: -1001234567890, type: 'supergroup', title: 'Warehouse' },
        from: { id: 101, is_bot: false, first_name: 'Worker' },
        text: 'Aziz Karimovga 10 ta MP-26 ketdi, sotuvchi Sardor',
      },
    });
    const markup = apiCalls[0]?.payload.reply_markup as {
      inline_keyboard: Array<Array<{ callback_data: string }>>;
    };
    const confirmData = markup.inline_keyboard[0]![0]!.callback_data;
    const draftId = confirmData.split(':')[1]!;

    await bot.handleUpdate(makeCallbackUpdate(confirmData, 202, 'Dilshod'));

    expect(erp.createSale).toHaveBeenCalledTimes(1);
    expect(store.get(draftId)?.status).toBe('completed');
    const sentTexts = apiCalls
      .filter((c) => c.method === 'sendMessage')
      .map((c) => String(c.payload.text));
    expect(sentTexts.some((t) => t.includes('xatolik'))).toBe(false);
    const fallback = apiCalls.filter((c) => c.method === 'sendMessage').at(-1);
    expect(String(fallback?.payload.text)).toContain('SAL-2026-0042');
    expect(fallback?.payload.reply_parameters).toEqual({
      message_id: 80,
      allow_sending_without_reply: true,
    });
  });

  it('still creates the sale when answering the Confirm tap fails', async () => {
    const { bot, erp, store, apiCalls } = setupConfirmTest();
    bot.api.config.use(async (prev, method, payload, signal) => {
      if (method === 'answerCallbackQuery') {
        return {
          ok: false,
          error_code: 400,
          description: 'Bad Request: query is too old',
        } as never;
      }
      return prev(method, payload, signal);
    });
    const warnLog = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await bot.handleUpdate({
      update_id: 1,
      message: {
        message_id: 81,
        date: 1733350000,
        chat: { id: -1001234567890, type: 'supergroup', title: 'Warehouse' },
        from: { id: 101, is_bot: false, first_name: 'Worker' },
        text: 'Aziz Karimovga 10 ta MP-26 ketdi, sotuvchi Sardor',
      },
    });
    const markup = apiCalls[0]?.payload.reply_markup as {
      inline_keyboard: Array<Array<{ callback_data: string }>>;
    };
    const confirmData = markup.inline_keyboard[0]![0]!.callback_data;

    await bot.handleUpdate(makeCallbackUpdate(confirmData));

    expect(erp.createSale).toHaveBeenCalledTimes(1);
    expect(store.get(confirmData.split(':')[1]!)?.status).toBe('completed');
    expect(warnLog).toHaveBeenCalledWith(expect.stringContaining('callback_answer_failed'));
    warnLog.mockRestore();
  });

  it('still updates the message when answering a pick or Cancel tap fails', async () => {
    const { bot, apiCalls } = setupConfirmTest({
      erp: {
        getClients: vi.fn().mockResolvedValue({
          items: [
            { id: 12, name: 'Aziz Karimov', companyName: null, phone: null, address: null },
            { id: 15, name: 'Azizbek Tursunov', companyName: null, phone: null, address: null },
          ],
          total: 2,
        }),
      },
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
            { productQuery: 'MP-26', quantity: 2, unit: 'kg', unitPrice: null, priceUnit: null },
          ],
        }),
      },
    });
    bot.api.config.use(async (prev, method, payload, signal) => {
      if (method === 'answerCallbackQuery') {
        return {
          ok: false,
          error_code: 400,
          description: 'Bad Request: query is too old',
        } as never;
      }
      return prev(method, payload, signal);
    });
    const warnLog = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await bot.handleUpdate({
      update_id: 1,
      message: {
        message_id: 96,
        date: 1733350000,
        chat: { id: -1001234567890, type: 'supergroup', title: 'Warehouse' },
        from: { id: 101, is_bot: false, first_name: 'Worker' },
        text: 'Azizga 2 ta MP-26, sotuvchi Sardor',
      },
    });
    const markup = apiCalls[0]?.payload.reply_markup as {
      inline_keyboard: Array<Array<{ callback_data: string }>>;
    };
    const pickClient = markup.inline_keyboard[0]![0]!.callback_data;

    await bot.handleUpdate(makeCallbackUpdate(pickClient));
    await bot.handleUpdate(makeCallbackUpdate(`no:${pickClient.split(':')[1]}`));

    const edits = apiCalls
      .filter((c) => c.method === 'editMessageText')
      .map((c) => String(c.payload.text));
    expect(edits).toHaveLength(2);
    expect(edits[0]).toContain('sardor@mtprofi.uz');
    expect(edits[1]).toContain('bekor qilindi');
    warnLog.mockRestore();
  });

  it('cancels draft without calling ERP createSale', async () => {
    const { bot, erp, apiCalls } = setupConfirmTest();

    await bot.handleUpdate({
      update_id: 1,
      message: {
        message_id: 78,
        date: 1733350000,
        chat: { id: -1001234567890, type: 'supergroup', title: 'Warehouse' },
        from: { id: 101, is_bot: false, first_name: 'Worker' },
        text: 'Aziz Karimovga 10 ta MP-26 ketdi, sotuvchi Sardor',
      },
    });

    const markup = apiCalls[0]?.payload.reply_markup as {
      inline_keyboard: Array<Array<{ callback_data: string }>>;
    };
    const cancelData = markup.inline_keyboard[0]![1]!.callback_data;

    await bot.handleUpdate(makeCallbackUpdate(cancelData, 202, 'Dilshod'));

    expect(erp.createSale).not.toHaveBeenCalled();
    const editCall = apiCalls.find((c) => c.method === 'editMessageText');
    expect(String(editCall?.payload.text)).toContain('bekor qilindi');
  });

  it('releases Confirm lock on transient ERP error so retry with same releaseKey succeeds', async () => {
    let attempt = 0;
    const { bot, erp, apiCalls, defaultSale } = setupConfirmTest({
      createSaleImpl: async () => {
        attempt += 1;
        if (attempt === 1) {
          throw new ErpApiError(503, undefined, undefined, 'Service Unavailable');
        }
        return { sale: defaultSale, created: false };
      },
    });

    await bot.handleUpdate({
      update_id: 1,
      message: {
        message_id: 79,
        date: 1733350000,
        chat: { id: -1001234567890, type: 'supergroup', title: 'Warehouse' },
        from: { id: 101, is_bot: false, first_name: 'Worker' },
        text: 'Aziz Karimovga 10 ta MP-26 ketdi, sotuvchi Sardor',
      },
    });

    const markup = apiCalls[0]?.payload.reply_markup as {
      inline_keyboard: Array<Array<{ callback_data: string }>>;
    };
    const confirmData = markup.inline_keyboard[0]![0]!.callback_data;

    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});

    await bot.handleUpdate(makeCallbackUpdate(confirmData));
    await bot.handleUpdate(makeCallbackUpdate(confirmData));

    expect(erp.createSale).toHaveBeenCalledTimes(2);
    const editCall = apiCalls.find((c) => c.method === 'editMessageText');
    expect(String(editCall?.payload.text)).toContain('SAL-2026-0042');
    expect(errorLog).toHaveBeenCalledWith(expect.stringContaining('"event":"create_sale_failed"'));
    errorLog.mockRestore();
  });

  it('handles ambiguous product and salesperson candidate selection callbacks', async () => {
    const { bot, apiCalls } = setupConfirmTest({
      extractor: {
        extract: vi.fn().mockResolvedValue({
          isWarehouseRelease: true,
          clientQuery: 'Aziz Karimov',
          salespersonQuery: 'Malika',
          saleDate: null,
          deliveryAddress: null,
          notes: null,
          paymentNote: null,
          items: [
            {
              productQuery: 'Milk powder',
              quantity: 5,
              unit: 'kg',
              unitPrice: null,
              priceUnit: null,
            },
          ],
        }),
      },
      erp: {
        getProducts: vi.fn().mockResolvedValue({
          items: [
            {
              id: 57,
              name: 'Milk powder 26%',
              sku: 'MP-26',
              manufacturer: null,
              unit: { id: 1, code: 'kg', name: 'kg' },
              packSize: null,
              packPrice: null,
              price: '50000.00',
            },
            {
              id: 58,
              name: 'Milk powder 1.5%',
              sku: 'MP-15',
              manufacturer: null,
              unit: { id: 1, code: 'kg', name: 'kg' },
              packSize: null,
              packPrice: null,
              price: '40000.00',
            },
          ],
          total: 2,
        }),
        getSalespeople: vi.fn().mockResolvedValue([
          { id: 9, email: 'malika.a@mtprofi.uz' },
          { id: 10, email: 'malika.k@mtprofi.uz' },
        ]),
      },
    });

    await bot.handleUpdate({
      update_id: 1,
      message: {
        message_id: 80,
        date: 1733350000,
        chat: { id: -1001234567890, type: 'supergroup', title: 'Warehouse' },
        from: { id: 101, is_bot: false, first_name: 'Worker' },
        text: 'Azizga 5 ta Milk powder, sotuvchi Malika',
      },
    });

    const prMarkup = apiCalls[0]?.payload.reply_markup as {
      inline_keyboard: Array<Array<{ callback_data: string }>>;
    };
    const prData = prMarkup.inline_keyboard[0]![0]!.callback_data;
    expect(prData).toMatch(/^pr:/);

    await bot.handleUpdate(makeCallbackUpdate(prData));
    const spEdit = apiCalls.filter((c) => c.method === 'editMessageText')[0];
    const spMarkup = spEdit?.payload.reply_markup as {
      inline_keyboard: Array<Array<{ callback_data: string }>>;
    };
    const spData = spMarkup.inline_keyboard[0]![0]!.callback_data;
    expect(spData).toMatch(/^sp:/);

    await bot.handleUpdate(makeCallbackUpdate(spData));
    const summaryEdit = apiCalls.filter((c) => c.method === 'editMessageText')[1];
    expect(String(summaryEdit?.payload.text)).toContain('malika.a@mtprofi.uz');
  });

  it('handles expired/unknown callbacks and unpriced product picked from list', async () => {
    const { bot, apiCalls } = setupConfirmTest({
      extractor: {
        extract: vi.fn().mockResolvedValue({
          isWarehouseRelease: true,
          clientQuery: 'Aziz Karimov',
          salespersonQuery: 'Sardor',
          saleDate: null,
          deliveryAddress: null,
          notes: null,
          paymentNote: null,
          items: [
            {
              productQuery: 'Milk powder',
              quantity: 5,
              unit: 'kg',
              unitPrice: null,
              priceUnit: null,
            },
          ],
        }),
      },
      erp: {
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
            {
              id: 58,
              name: 'Milk powder NoPrice',
              sku: 'MP-NP',
              manufacturer: null,
              unit: null,
              packSize: null,
              packPrice: null,
              price: null,
            },
          ],
          total: 2,
        }),
      },
    });

    await bot.handleUpdate(makeCallbackUpdate('ok:nonexistent'));
    expect(String(apiCalls[0]?.payload.text)).toContain('muddati tugagan');

    await bot.handleUpdate({
      update_id: 2,
      message: {
        message_id: 90,
        date: 1733350000,
        chat: { id: -1001234567890, type: 'supergroup', title: 'Warehouse' },
        from: { id: 101, is_bot: false, first_name: 'Worker' },
        text: 'Azizga 5 ta Milk powder, sotuvchi Sardor',
      },
    });

    const prMarkup = apiCalls[1]?.payload.reply_markup as {
      inline_keyboard: Array<Array<{ callback_data: string }>>;
    };
    const noPriceData = prMarkup.inline_keyboard[1]![0]!.callback_data;
    await bot.handleUpdate(makeCallbackUpdate(noPriceData));
    const editCall = apiCalls.find((c) => c.method === 'editMessageText');
    expect(String(editCall?.payload.text)).toContain('narx belgilanmagan');
    expect(String(editCall?.payload.text)).not.toContain('ERP');

    // Already cancelled draft cannot be cancelled or confirmed again, and unknown action is handled
    const cancelAgainData = noPriceData.replace(/^pr:/, 'no:').split(':').slice(0, 2).join(':');
    await bot.handleUpdate(makeCallbackUpdate(cancelAgainData));
    await bot.handleUpdate(makeCallbackUpdate('bad_action'));
    expect(apiCalls.some((c) => c.method === 'answerCallbackQuery')).toBe(true);
  });

  it('handles duplicate candidate picks and unknown candidate IDs gracefully', async () => {
    const { bot, apiCalls } = setupConfirmTest({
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
            { productQuery: 'MP-26', quantity: 2, unit: 'kg', unitPrice: null, priceUnit: null },
          ],
        }),
      },
      erp: {
        getClients: vi.fn().mockResolvedValue({
          items: [
            { id: 12, name: 'Aziz Karimov', companyName: null, phone: null, address: null },
            { id: 15, name: 'Azizbek Tursunov', companyName: null, phone: null, address: null },
          ],
          total: 2,
        }),
      },
    });

    await bot.handleUpdate({
      update_id: 1,
      message: {
        message_id: 95,
        date: 1733350000,
        chat: { id: -1001234567890, type: 'supergroup', title: 'Warehouse' },
        from: { id: 101, is_bot: false, first_name: 'Worker' },
        text: 'Azizga 2 ta MP-26, sotuvchi Sardor',
      },
    });

    const markup = apiCalls[0]?.payload.reply_markup as {
      inline_keyboard: Array<Array<{ callback_data: string }>>;
    };
    const pickClient = markup.inline_keyboard[0]![0]!.callback_data;
    const draftId = pickClient.split(':')[1]!;

    await bot.handleUpdate(makeCallbackUpdate(`cl:${draftId}:99999`));
    await bot.handleUpdate(makeCallbackUpdate(pickClient));
    await bot.handleUpdate(makeCallbackUpdate(pickClient));
    await bot.handleUpdate(makeCallbackUpdate(`unknown:${draftId}`));

    const answers = apiCalls
      .filter((c) => c.method === 'answerCallbackQuery')
      .map((c) => String(c.payload.text));
    expect(answers).toContain('Mijoz topilmadi.');
    expect(answers).toContain('Mijoz allaqachon tanlangan.');
    expect(answers).toContain("Noma'lum amal.");
  });
});
