import type { Update } from 'grammy/types';
import { describe, expect, it, vi } from 'vitest';
import { createBot } from '../../src/bot/bot.js';
import type { ErpClient } from '../../src/erp/client.js';
import type { ResolveRequest } from '../../src/parser/resolver.js';
import { InMemoryPendingSaleStore } from '../../src/state/pending-sales.js';

const CHAT = -1001234567890;

function product(id: number, name: string, packSize: string | null = '25.00') {
  return {
    id,
    name,
    sku: null,
    manufacturer: null,
    unit: { id: 1, code: 'kg', name: 'kg' },
    packSize,
    packPrice: null,
    price: '20000.00',
  };
}

function openItem(productQuery: string) {
  return { productQuery, quantity: null, unit: null, unitPrice: null, priceUnit: null };
}

interface SetupOptions {
  products?: ReturnType<typeof product>[];
  items?: Array<Record<string, unknown>>;
  salespersonQuery?: string | null;
  release?: Record<string, unknown>;
  salespersonByTelegramId?: Map<number, string>;
}

function setup(options: SetupOptions = {}) {
  const resolve = vi.fn(async (r: ResolveRequest) => ({
    clientIds: r.clients.map((c) => c.id),
    productIds: r.productQueries.map(() => r.products.map((p) => p.id)),
  }));
  const sent: Array<{ method: string; payload: Record<string, unknown> }> = [];
  let nextId = 1000;
  const erp: ErpClient = {
    getClients: vi.fn().mockResolvedValue({
      items: [{ id: 1, name: 'Alfa Farm', companyName: null, phone: null, address: null }],
      total: 1,
    }),
    getProducts: vi.fn().mockResolvedValue({
      items: options.products ?? [
        {
          id: 7,
          name: 'Clean SW',
          sku: null,
          manufacturer: null,
          unit: { id: 1, code: 'kg', name: 'kg' },
          packSize: '25.00',
          packPrice: '500000.00',
          price: '20000.00',
        },
      ],
      total: 1,
    }),
    getSalespeople: vi.fn().mockResolvedValue([{ id: 4, email: 'sardor@mtprofi.uz' }]),
    createSale: vi.fn().mockResolvedValue({
      created: true,
      sale: {
        number: 'SAL-1',
        total: '1.00',
        client: { name: 'Alfa Farm', companyName: null },
        salesperson: { email: 'sardor@mtprofi.uz' },
      },
    }),
  };
  const extract = vi.fn();
  const bot = createBot({
    token: 'test-token',
    allowedGroupIds: [CHAT],
    tz: 'Asia/Tashkent',
    erp,
    extractor: {
      extract: extract.mockResolvedValue({
        isWarehouseRelease: true,
        clientQuery: 'Alfa Farm',
        salespersonQuery:
          options.salespersonQuery === undefined ? 'Sardor' : options.salespersonQuery,
        saleDate: '2026-12-22',
        deliveryAddress: null,
        notes: null,
        paymentNote: 'Перечисление',
        items: options.items ?? [
          {
            productQuery: 'Clean SW',
            quantity: null,
            unit: null,
            unitPrice: 450000,
            priceUnit: 'pcs',
          },
        ],
        ...options.release,
      }),
    },
    store: new InMemoryPendingSaleStore(),
    resolver: { resolve },
    salespersonByTelegramId:
      options.salespersonByTelegramId ?? new Map([[101, 'sardor@mtprofi.uz']]),
  });
  bot.botInfo = {
    id: 999999,
    is_bot: true,
    first_name: 'Bot',
    username: 'bot',
    can_join_groups: true,
    can_read_all_group_messages: true,
    supports_inline_queries: false,
    can_connect_to_business: false,
    has_main_web_app: false,
  };
  bot.api.config.use(async (_prev, method, payload) => {
    sent.push({ method, payload: payload as Record<string, unknown> });
    if (method === 'sendMessage') {
      return {
        ok: true,
        result: { message_id: nextId++, date: 0, chat: { id: CHAT, type: 'supergroup' } },
      } as never;
    }
    return { ok: true, result: true } as never;
  });
  return { bot, erp, sent, resolve, extract };
}

function message(text: string, messageId: number, replyToId?: number): Update {
  const chat = { id: CHAT, type: 'supergroup' as const, title: 'W' };
  return {
    update_id: messageId,
    message: {
      message_id: messageId,
      date: 0,
      chat,
      from: { id: 101, is_bot: false, first_name: 'W' },
      text,
      ...(replyToId !== undefined
        ? {
            reply_to_message: {
              message_id: replyToId,
              date: 0,
              chat,
              text: '?',
              reply_to_message: undefined,
            },
          }
        : {}),
    },
  };
}

function tap(data: string, onMessageId: number): Update {
  return {
    update_id: 500,
    callback_query: {
      id: 'cb',
      from: { id: 101, is_bot: false, first_name: 'W' },
      chat_instance: 'ci',
      message: {
        message_id: onMessageId,
        date: 0,
        chat: { id: CHAT, type: 'supergroup', title: 'W' },
      },
      data,
    },
  };
}

function textOf(entry: { payload: Record<string, unknown> } | undefined): string {
  return String(entry?.payload.text);
}

function buttons(entry: { payload: Record<string, unknown> } | undefined): string[] {
  const keyboard = entry?.payload.reply_markup as {
    inline_keyboard: Array<Array<{ callback_data: string }>>;
  };
  return keyboard.inline_keyboard.flat().map((b) => b.callback_data);
}

const TWO_PRODUCTS = [product(7, 'Clean SW'), product(8, 'Oxy Foam')];

describe('quantity replies', () => {
  it('fills only the prompted item when two people reply to the same prompt', async () => {
    const { bot, sent } = setup({
      products: TWO_PRODUCTS,
      items: [openItem('Clean SW'), openItem('Oxy Foam')],
    });

    await bot.handleUpdate(message('release', 1));
    await bot.handleUpdate(message('100 kg', 2, 1000));
    expect(textOf(sent[1])).toContain('Oxy Foam');

    await bot.handleUpdate(message('200 kg', 3, 1000));
    expect(textOf(sent[2])).toContain('allaqachon kiritilgan');

    await bot.handleUpdate(message('50 kg', 4, 1001));
    const summary = textOf(sent[3]);
    expect(summary).toContain('100.00 kg');
    expect(summary).toContain('50.00 kg');
    expect(summary).not.toContain('200.00 kg');
  });

  it('never reads a late quantity reply as a salesperson name', async () => {
    const { bot, erp, sent } = setup({
      salespersonQuery: null,
      salespersonByTelegramId: new Map(),
      items: [openItem('Clean SW')],
    });

    await bot.handleUpdate(message('release', 1));
    await bot.handleUpdate(message('100 kg', 2, 1000));
    expect(textOf(sent[1])).toContain('Sotuvchi');

    await bot.handleUpdate(message('Sardor', 3, 1000));
    expect(textOf(sent[2])).toContain('allaqachon kiritilgan');
    expect(erp.getSalespeople).not.toHaveBeenCalled();
  });

  it('keeps the item of a retry prompt', async () => {
    const { bot, sent } = setup({
      products: TWO_PRODUCTS,
      items: [openItem('Clean SW'), openItem('Oxy Foam')],
    });

    await bot.handleUpdate(message('release', 1));
    await bot.handleUpdate(message('qancha?', 2, 1000));
    await bot.handleUpdate(message('100 kg', 3, 1000));
    await bot.handleUpdate(message('200 kg', 4, 1001));

    expect(textOf(sent[3])).toContain('allaqachon kiritilgan');
  });

  it('remembers the item when a product choice is edited into a quantity prompt', async () => {
    const { bot, sent } = setup({
      salespersonQuery: null,
      salespersonByTelegramId: new Map(),
      products: [product(7, 'Barrier 25i'), product(8, 'Barrier 50x')],
      items: [openItem('Barrier')],
    });

    await bot.handleUpdate(message('release', 1));
    await bot.handleUpdate(tap(buttons(sent[0])[0]!, 1000));
    expect(sent.some((s) => s.method === 'editMessageText')).toBe(true);

    await bot.handleUpdate(message('100 kg', 2, 1000));
    await bot.handleUpdate(message('200 kg', 3, 1000));

    expect(textOf(sent.at(-1))).toContain('allaqachon kiritilgan');
  });

  it('asks for kg when the product has no pack size', async () => {
    const { bot, sent } = setup({
      products: [product(7, 'Clean SW', null)],
      items: [openItem('Clean SW')],
    });

    await bot.handleUpdate(message('release', 1));
    expect(textOf(sent[0])).not.toContain('шт');

    await bot.handleUpdate(message('qancha?', 2, 1000));
    expect(textOf(sent[1])).not.toContain('шт');

    await bot.handleUpdate(message('3 шт', 3, 1000));
    expect(textOf(sent[2])).toContain("qadoq hajmi ko'rsatilmagan");
    expect(textOf(sent[2])).toContain('kg');
    expect(textOf(sent[2])).not.toContain('шт');

    await bot.handleUpdate(message('75 kg', 4, 1002));
    expect(textOf(sent[3])).toContain('75.00 kg');
  });

  it.each(['75 кг', '3 шт'])(
    'keeps a price with no quantity or unit per kg after the reply "%s"',
    async (reply) => {
      const { bot, erp, sent } = setup({
        items: [{ ...openItem('Clean SW'), unitPrice: 18000 }],
      });

      await bot.handleUpdate(message('release', 1));
      await bot.handleUpdate(message(reply, 2, 1000));
      await bot.handleUpdate(tap(buttons(sent[1])[0]!, 1001));

      expect(textOf(sent[1])).toContain('18 000.00/kg · Tizimda: 20 000.00/kg');
      expect(erp.createSale).toHaveBeenCalledWith(
        expect.objectContaining({
          notes: "To'lov: Перечисление\nXabardagi narxlar: Clean SW 18000/кг",
          items: [{ productId: 7, quantity: '75.00', discountPct: '10.00' }],
        }),
      );
    },
  );

  it('keeps a price per piece when pieces without a pack size are answered in kg', async () => {
    const { bot, erp, sent } = setup({
      products: [product(7, 'Clean SW', null)],
      items: [{ ...openItem('Clean SW'), quantity: 3, unit: 'pcs', unitPrice: 450000 }],
    });

    await bot.handleUpdate(message('release', 1));
    await bot.handleUpdate(message('75 кг', 2, 1000));
    await bot.handleUpdate(tap(buttons(sent[1])[0]!, 1001));

    expect(textOf(sent[1])).toContain("450 000.00/dona · Tizimda: noma'lum/dona");
    expect(erp.createSale).toHaveBeenCalledWith(
      expect.objectContaining({
        notes: "To'lov: Перечисление\nXabardagi narxlar: Clean SW 450000/шт",
        items: [{ productId: 7, quantity: '75.00' }],
      }),
    );
  });
});

describe('failure logs', () => {
  it.each([
    ['extraction_failed', { clientQuery: 'Alfa Farm' }],
    ['resolver_failed', { clientQuery: 'Бета' }],
  ])('logs %s with the error name only', async (event, release) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const failure = new TypeError('secret payload');
    const { bot, resolve, extract } = setup({ release });
    if (event === 'extraction_failed') {
      extract.mockRejectedValue(failure);
    } else {
      resolve.mockRejectedValue(failure);
    }

    await bot.handleUpdate(message('release', 1));

    expect(log.mock.calls).toEqual([
      [JSON.stringify({ level: 'error', event, error: 'TypeError' })],
    ]);
    log.mockRestore();
  });
});

describe('real release format', () => {
  const item = { unit: 'kg', unitPrice: null, priceUnit: null };

  it('asks to tap a client the resolver guessed, then shows the summary', async () => {
    const { bot, sent, resolve } = setup({
      release: {
        clientQuery: 'Алфа фермаси',
        salespersonQuery: null,
        items: [{ ...item, productQuery: 'Кислота', quantity: 2, unit: 'pcs' }],
      },
    });
    resolve.mockResolvedValue({ clientIds: [1], productIds: [] });

    await bot.handleUpdate(message('release', 1));

    expect(textOf(sent[0])).toContain('Mijozni tasdiqlang');
    expect(buttons(sent[0])).toEqual([
      expect.stringMatching(/^cl:.+:1$/),
      expect.stringMatching(/^no:/),
    ]);

    await bot.handleUpdate(tap(buttons(sent[0])[0]!, 1000));

    const text = textOf(sent.find((s) => s.method === 'editMessageText'));
    expect(text).toContain('Clean SW');
    expect(text).toContain('50.00 kg');
    expect(text).toContain('sardor@mtprofi.uz');
  });

  it('sends only the unmatched names to the resolver', async () => {
    const { bot, resolve } = setup({
      products: TWO_PRODUCTS,
      release: {
        items: [
          { ...item, productQuery: 'Clean SW', quantity: 1 },
          { ...item, productQuery: 'Кўпик', quantity: 1 },
        ],
      },
    });

    await bot.handleUpdate(message('release', 1));

    expect(resolve).toHaveBeenCalledWith(
      expect.objectContaining({ clientQuery: null, productQueries: ['Кўпик'], clients: [] }),
    );
  });

  it('matches catalog names and nicknames without asking the model', async () => {
    const { bot, sent, resolve } = setup({
      products: [
        product(5, 'Ликра КуФит Плус'),
        product(11, 'Лимукра Панзен Фит'),
        product(26, 'Oxy Foam'),
      ],
      release: {
        items: ['Панзенфит', 'Куфит плюс', 'Пена'].map((productQuery) => ({
          ...item,
          productQuery,
          quantity: 100,
        })),
      },
    });

    await bot.handleUpdate(message('release', 1));

    expect(resolve).not.toHaveBeenCalled();
    const summary = textOf(sent[0]);
    expect(summary).toContain('Лимукра Панзен Фит');
    expect(summary).toContain('Ликра КуФит Плус');
    expect(summary).toContain('Oxy Foam');
  });

  it('asks instead of falling back when the named salesperson is unknown', async () => {
    const { bot, sent, resolve } = setup({
      release: {
        salespersonQuery: 'Номаълум',
        items: [{ ...item, productQuery: 'Clean SW', quantity: 1 }],
      },
    });

    await bot.handleUpdate(message('release', 1));

    expect(textOf(sent[0])).toContain("Sotuvchi ko'rsatilmagan");
    expect(resolve).not.toHaveBeenCalled();
  });

  it("asks when the poster's mapped email is not an ERP salesperson", async () => {
    const { bot, erp, sent } = setup({
      salespersonByTelegramId: new Map([[101, 'gone@mtprofi.uz']]),
      release: {
        salespersonQuery: null,
        items: [{ ...item, productQuery: 'Clean SW', quantity: 1 }],
      },
    });

    await bot.handleUpdate(message('release', 1));

    expect(erp.getSalespeople).toHaveBeenCalled();
    expect(textOf(sent[0])).toContain("Sotuvchi ko'rsatilmagan");
  });

  it('creates no draft when the resolver fails', async () => {
    const { bot, sent, resolve } = setup({ release: { clientQuery: 'Бета' } });
    resolve.mockRejectedValue(new Error('down'));

    await bot.handleUpdate(message('release', 1));

    expect(textOf(sent[0])).toContain('tahlil qilishda xatolik');
    expect(sent).toHaveLength(1);
  });

  it('asks for a missing quantity, converts pieces and sends discount and notes', async () => {
    const { bot, erp, sent } = setup();

    await bot.handleUpdate(message('release', 1));
    expect(String(sent[0]?.payload.text)).toContain('miqdor');

    await bot.handleUpdate(message('qancha?', 2, 1000));
    expect(String(sent[1]?.payload.text)).toContain('tushunmadim');

    await bot.handleUpdate(message('13шт', 3, 1001));
    const summary = String(sent[2]?.payload.text);
    expect(summary).toContain('325.00 kg');
    expect(summary).toContain('13 dona');
    expect(summary).toContain('Перечисление');
    expect(erp.createSale).not.toHaveBeenCalled();

    const keyboard = sent[2]?.payload.reply_markup as {
      inline_keyboard: Array<Array<{ callback_data: string }>>;
    };
    await bot.handleUpdate({
      update_id: 10,
      callback_query: {
        id: 'cb',
        from: { id: 101, is_bot: false, first_name: 'W' },
        chat_instance: 'ci',
        message: { message_id: 1002, date: 0, chat: { id: CHAT, type: 'supergroup', title: 'W' } },
        data: keyboard.inline_keyboard[0]![0]!.callback_data,
      },
    });

    expect(erp.createSale).toHaveBeenCalledWith(
      expect.objectContaining({
        paymentMethod: 'cash',
        notes: "To'lov: Перечисление\nXabardagi narxlar: Clean SW 450000/шт",
        items: [{ productId: 7, quantity: '325.00', discountPct: '10.00' }],
      }),
    );
  });
});
