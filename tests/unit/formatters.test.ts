import { describe, expect, it } from 'vitest';
import {
  composeSaleNotes,
  escapeHtml,
  formatCancelledSale,
  formatConfirmedSale,
  formatErpError,
  formatSaleSummary,
} from '../../src/bot/formatters.js';
import { ErpApiError } from '../../src/erp/client.js';

describe('bot formatters', () => {
  it('composes sale notes from remarks, payment wording and message prices', () => {
    expect(
      composeSaleNotes({
        notes: 'Отгрузил грузчик',
        paymentNote: 'Перечисление',
        items: [{ productQuery: 'Пена', unitPrice: 470000, priceUnit: 'pcs' }],
      }),
    ).toBe("Отгрузил грузчик\nTo'lov: Перечисление\nXabardagi narxlar: Пена 470000/шт");
    expect(composeSaleNotes({ notes: null, paymentNote: null, items: [] })).toBeNull();
  });

  it('words the duplicate warning as an identical existing request', () => {
    const text = formatSaleSummary({
      client: { id: 1, name: 'Alfa', companyName: null, phone: null, address: null },
      salesperson: { id: 4, email: 's@mtprofi.uz' },
      saleDate: '2026-12-22',
      deliveryAddress: null,
      notes: null,
      isDuplicate: true,
      items: [],
    });

    expect(text).toContain("xuddi shunday so'rov allaqachon mavjud");
  });

  it('escapes HTML special characters safely', () => {
    expect(escapeHtml('A < B & "C"')).toBe('A &lt; B &amp; &quot;C&quot;');
  });

  it('formats Uzbek sale summary with client, salesperson, items, and totals', () => {
    const text = formatSaleSummary({
      client: {
        id: 12,
        name: 'Aziz <Karimov>',
        companyName: 'Karimov Foods',
        phone: null,
        address: null,
      },
      salesperson: { id: 4, email: 'sardor@mtprofi.uz' },
      saleDate: '2026-12-05',
      deliveryAddress: null,
      notes: '2-darvoza',
      items: [
        {
          product: {
            id: 57,
            name: 'Milk powder 26%',
            sku: 'MP-26',
            manufacturer: null,
            unit: { id: 1, code: 'kg', name: 'kg' },
            packSize: '25.00',
            packPrice: '1250000.00',
            price: '50000.00',
          },
          quantity: 10,
          discountPct: 5,
        },
      ],
    });

    expect(text).toContain('Aziz &lt;Karimov&gt;');
    expect(text).toContain('Karimov Foods');
    expect(text).toContain('sardor@mtprofi.uz');
    expect(text).toContain('Naqd');
    expect(text).toContain('Milk powder 26%');
    expect(text).toContain('475 000.00');
  });

  it('formats confirmed and cancelled messages', () => {
    const confirmed = formatConfirmedSale(
      {
        id: 318,
        number: 'SAL-2026-0042',
        status: 'created',
        isPaid: false,
        saleDate: '2026-12-05',
        total: '475000.00',
        client: { id: 12, name: 'Aziz Karimov', companyName: null },
        createdBy: { id: 77, email: 'bot@mtprofi.uz' },
        salesperson: { id: 4, email: 'sardor@mtprofi.uz' },
        createdAt: '2026-12-05T09:15:02.000Z',
        paymentMethod: 'cash',
        deliveryAddress: null,
        notes: null,
        items: [],
      },
      'Dilshod',
    );
    expect(confirmed).toContain('SAL-2026-0042');
    expect(confirmed).toContain('Dilshod');

    expect(formatCancelledSale('Dilshod')).toContain('Dilshod');
  });

  it('maps every documented ERP error code to a clear Uzbek message', () => {
    const codes = [
      new ErpApiError(400, 'invalid_input', undefined, 'bad quantity'),
      new ErpApiError(401, undefined, undefined, 'Unauthorized'),
      new ErpApiError(403, 'not_allowed', undefined, 'Missing header'),
      new ErpApiError(404, 'client_not_found', undefined, 'No client'),
      new ErpApiError(404, 'user_not_found', undefined, 'No user'),
      new ErpApiError(404, 'product_not_found', { productIds: [57] }, 'No product'),
      new ErpApiError(409, 'product_inactive', { productIds: [58] }, 'Inactive'),
      new ErpApiError(409, 'product_no_price', { productIds: [59] }, 'No price'),
      new ErpApiError(
        409,
        'salesperson_not_seller',
        { salesperson: { id: 4, email: 'sardor@mtprofi.uz' } },
        'Not seller',
      ),
      new ErpApiError(409, 'sale_numbers_exhausted', undefined, 'Exhausted'),
    ];

    const unmapped = [
      new ErpApiError(500, undefined, undefined, 'Boom'),
      new ErpApiError(418, undefined, undefined, 'Teapot'),
      new Error('network down'),
    ];
    for (const err of [...codes, ...unmapped]) {
      const formatted = formatErpError(err);
      expect(formatted.length).toBeGreaterThan(10);
      expect(formatted).not.toContain('ERP');
    }

    expect(formatErpError(codes[5]!)).toContain('57');
    expect(formatErpError(codes[7]!)).toContain('59');
    expect(formatErpError(codes[8]!)).toContain('sardor@mtprofi.uz');
  });
});
