import { describe, expect, it, vi } from 'vitest';
import { ErpApiError, HttpErpClient } from '../../src/erp/client.js';
import { formatErpDecimal, formatReleaseKey, getSaleDateInTimezone } from '../../src/erp/format.js';

describe('ERP formatting helpers', () => {
  it('formats numbers as 2-decimal strings', () => {
    expect(formatErpDecimal(10)).toBe('10.00');
    expect(formatErpDecimal(2.5)).toBe('2.50');
    expect(formatErpDecimal(12.345)).toBe('12.35');
    expect(formatErpDecimal(0)).toBe('0.00');
  });

  it('rejects non-finite or negative decimals', () => {
    expect(() => formatErpDecimal(-1)).toThrow();
    expect(() => formatErpDecimal(Number.NaN)).toThrow();
  });

  it('builds a valid releaseKey from chatId and messageId', () => {
    expect(formatReleaseKey(-1001234567890, 4521)).toBe('-1001234567890:4521');
  });

  it('formats saleDate in Asia/Tashkent timezone as YYYY-MM-DD', () => {
    // 2026-12-04T20:30:00Z is 2026-12-05 01:30:00 in Asia/Tashkent (UTC+5)
    const utcEvening = new Date('2026-12-04T20:30:00.000Z');
    expect(getSaleDateInTimezone('Asia/Tashkent', utcEvening)).toBe('2026-12-05');
  });
});

describe('HttpErpClient', () => {
  const baseUrl = 'https://api.mtprofi.example.com/api/v1';
  const token = 'secret-erp-token';

  it('calls GET /bot/products with Bearer auth and validates response', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          data: {
            items: [
              {
                id: 57,
                name: 'Milk powder 26%',
                sku: 'MP-26',
                manufacturer: { id: 3, name: 'Lacto' },
                unit: { id: 1, code: 'kg', name: 'kg' },
                packSize: '25.00',
                packPrice: '1250000.00',
                price: '50000.00',
              },
            ],
            total: 1,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const client = new HttpErpClient({
      baseUrl,
      token,
      fetchFn: fetchMock,
      retryDelayMs: 0,
    });

    const result = await client.getProducts({ search: 'Milk', page: 1, pageSize: 20 });

    expect(result.total).toBe(1);
    expect(result.items[0]?.id).toBe(57);
    expect(result.items[0]?.price).toBe('50000.00');
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${baseUrl}/bot/products?search=Milk&page=1&pageSize=20`);
    expect(new Headers(init.headers).get('Authorization')).toBe(`Bearer ${token}`);
  });

  it('calls GET /bot/clients and GET /bot/salespeople', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: {
              items: [
                {
                  id: 12,
                  name: 'Aziz Karimov',
                  companyName: 'Karimov Foods',
                  phone: '+998 90 123 45 67',
                  address: 'Tashkent',
                },
              ],
              total: 1,
            },
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: [
              { id: 4, email: 'sardor@mtprofi.uz' },
              { id: 9, email: 'malika@mtprofi.uz' },
            ],
          }),
          { status: 200 },
        ),
      );

    const client = new HttpErpClient({
      baseUrl,
      token,
      fetchFn: fetchMock,
      retryDelayMs: 0,
    });

    const clients = await client.getClients({ search: 'Aziz' });
    const salespeople = await client.getSalespeople();

    expect(clients.items[0]?.id).toBe(12);
    expect(salespeople).toHaveLength(2);
    expect(salespeople[0]?.email).toBe('sardor@mtprofi.uz');
  });

  it('sends X-Requested-With: mtprofi on POST /bot/sales and handles 201 and 200 identically', async () => {
    const saleBody = {
      id: 318,
      number: 'SAL-2026-0042',
      status: 'created' as const,
      isPaid: false,
      saleDate: '2026-12-04',
      total: '500000.00',
      client: { id: 12, name: 'Aziz Karimov', companyName: 'Karimov Foods' },
      // The ERP's service account stores a display name, not an address.
      createdBy: { id: 77, email: 'Telegram bot' },
      salesperson: { id: 4, email: 'sardor@mtprofi.uz' },
      createdAt: '2026-12-04T09:15:02.000Z',
      paymentMethod: 'cash' as const,
      deliveryAddress: null,
      notes: null,
      items: [],
    };

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: saleBody }), { status: 201 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: saleBody }), { status: 200 }));

    const client = new HttpErpClient({
      baseUrl,
      token,
      fetchFn: fetchMock,
      retryDelayMs: 0,
    });

    const payload = {
      releaseKey: '-1001234567890:4521',
      clientId: 12,
      salespersonId: 4,
      saleDate: '2026-12-04',
      paymentMethod: 'cash' as const,
      items: [{ productId: 57, quantity: '10.00' }],
    };

    const first = await client.createSale(payload);
    const repeat = await client.createSale(payload);

    expect(first.created).toBe(true);
    expect(first.sale.number).toBe('SAL-2026-0042');
    expect(repeat.created).toBe(false);
    expect(repeat.sale.number).toBe('SAL-2026-0042');

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const headers = new Headers(init.headers);
    expect(headers.get('X-Requested-With')).toBe('mtprofi');
    expect(headers.get('Authorization')).toBe(`Bearer ${token}`);
    expect(headers.get('Content-Type')).toBe('application/json');
  });

  it('retries POST /bot/sales on 5xx with the exact same releaseKey', async () => {
    const saleBody = {
      id: 318,
      number: 'SAL-2026-0042',
      status: 'created',
      isPaid: false,
      saleDate: '2026-12-04',
      total: '500000.00',
      client: { id: 12, name: 'Aziz Karimov', companyName: null },
      createdBy: { id: 77, email: 'bot@mtprofi.uz' },
      salesperson: { id: 4, email: 'sardor@mtprofi.uz' },
      createdAt: '2026-12-04T09:15:02.000Z',
      paymentMethod: 'cash',
      deliveryAddress: null,
      notes: null,
      items: [],
    };

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('Internal Server Error', { status: 502 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: saleBody }), { status: 201 }));

    const client = new HttpErpClient({
      baseUrl,
      token,
      fetchFn: fetchMock,
      retryDelayMs: 0,
      maxRetries: 2,
    });

    const result = await client.createSale({
      releaseKey: '-100123:10',
      clientId: 12,
      salespersonId: 4,
      saleDate: '2026-12-04',
      paymentMethod: 'cash',
      items: [{ productId: 57, quantity: '10.00' }],
    });

    expect(result.sale.id).toBe(318);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(
      JSON.parse((fetchMock.mock.calls[0]?.[1] as RequestInit).body as string).releaseKey,
    ).toBe('-100123:10');
    expect(
      JSON.parse((fetchMock.mock.calls[1]?.[1] as RequestInit).body as string).releaseKey,
    ).toBe('-100123:10');
  });

  it('retries POST /bot/sales after a network error or timeout with the same releaseKey', async () => {
    const saleBody = {
      id: 318,
      number: 'SAL-2026-0042',
      status: 'created',
      isPaid: false,
      saleDate: '2026-12-04',
      total: '500000.00',
      client: { id: 12, name: 'Aziz Karimov', companyName: null },
      createdBy: { id: 77, email: 'bot@mtprofi.uz' },
      salesperson: { id: 4, email: 'sardor@mtprofi.uz' },
      createdAt: '2026-12-04T09:15:02.000Z',
      paymentMethod: 'cash',
      deliveryAddress: null,
      notes: null,
      items: [],
    };

    // First attempt: connection reset. Second: our timeout aborts a request that never answers.
    // Third: the ERP replies 200 because the first attempt had already created the sale.
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockImplementationOnce(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
          }),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: saleBody }), { status: 200 }));

    const client = new HttpErpClient({
      baseUrl,
      token,
      fetchFn: fetchMock,
      retryDelayMs: 0,
      maxRetries: 2,
      timeoutMs: 10,
    });

    const result = await client.createSale({
      releaseKey: '-100123:11',
      clientId: 12,
      salespersonId: 4,
      saleDate: '2026-12-04',
      paymentMethod: 'cash',
      items: [{ productId: 57, quantity: '10.00' }],
    });

    expect(result).toMatchObject({ created: false, sale: { number: 'SAL-2026-0042' } });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const keys = fetchMock.mock.calls.map(
      ([, init]) => JSON.parse((init as RequestInit).body as string).releaseKey,
    );
    expect(keys).toEqual(['-100123:11', '-100123:11', '-100123:11']);
  });

  it('gives up after maxRetries network failures and rethrows the last error', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError('fetch failed'));
    const client = new HttpErpClient({ baseUrl, token, fetchFn: fetchMock, retryDelayMs: 0 });

    await expect(client.getSalespeople()).rejects.toThrow('fetch failed');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('does not retry 4xx errors and parses code and params into ErpApiError', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          statusCode: 409,
          error: 'Conflict',
          message: 'Product has no price',
          code: 'product_no_price',
          params: { productIds: [57, 61] },
        }),
        { status: 409, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const client = new HttpErpClient({
      baseUrl,
      token,
      fetchFn: fetchMock,
      retryDelayMs: 0,
      maxRetries: 2,
    });

    await expect(
      client.createSale({
        releaseKey: '-100123:11',
        clientId: 12,
        salespersonId: 4,
        saleDate: '2026-12-04',
        paymentMethod: 'cash',
        items: [{ productId: 57, quantity: '1.00' }],
      }),
    ).rejects.toMatchObject({
      name: 'ErpApiError',
      statusCode: 409,
      code: 'product_no_price',
      params: { productIds: [57, 61] },
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(new ErpApiError(401, undefined, undefined, 'Unauthorized').statusCode).toBe(401);
  });
});
