import { describe, expect, it } from 'vitest';
import { calculateLine, parseQuantityReply, type LineInput } from '../../src/erp/pricing.js';

const product = { price: '20000.00', packSize: '25.00', packPrice: '500000.00' };
const line = (over: Partial<LineInput> = {}): LineInput => ({
  quantity: 13,
  unit: 'pcs',
  unitPrice: null,
  priceUnit: 'pcs',
  ...over,
});

describe('calculateLine', () => {
  it('converts pieces to kg with the pack size', () => {
    expect(calculateLine(line(), product).quantityKg).toBe(325);
  });

  it('leaves quantity open when it, the unit or the pack size is missing', () => {
    expect(calculateLine(line({ quantity: null }), product).quantityKg).toBeNull();
    expect(calculateLine(line({ unit: null }), product).quantityKg).toBeNull();
    expect(calculateLine(line(), { ...product, packSize: null }).quantityKg).toBeNull();
  });

  it.each([
    [450000, 10, undefined],
    [400000, 20, undefined],
    [399000, 0, 'too_low'],
    [550000, 0, 'higher'],
    [500000, 0, undefined],
  ])('piece price %d gives discount %d, warning %s', (unitPrice, discountPct, warning) => {
    const result = calculateLine(line({ unitPrice }), product);
    expect(result.discountPct).toBe(discountPct);
    expect(result.warning).toBe(warning);
  });

  it('compares kg prices with price and keeps a stated discount', () => {
    expect(calculateLine(line({ unitPrice: 19000, priceUnit: 'kg' }), product).discountPct).toBe(5);
    expect(calculateLine(line({ unitPrice: 450000, discountPct: 3 }), product).discountPct).toBe(3);
  });

  it('compares a piece price with price x packSize, not packPrice', () => {
    const result = calculateLine(line({ unitPrice: 450000 }), {
      ...product,
      packPrice: '600000.00',
    });
    expect(result).toMatchObject({ erpPrice: 500000, discountPct: 10 });
  });

  it.each([{ price: null }, { packSize: null }])('has no piece price when %o', (missing) => {
    const result = calculateLine(line({ unitPrice: 450000 }), { ...product, ...missing });
    expect(result).toMatchObject({ erpPrice: null, discountPct: 0 });
  });
});

describe('parseQuantityReply', () => {
  it.each([
    ['300', 300, 'kg'],
    ['300кг', 300, 'kg'],
    ['1.000 kg', 1000, 'kg'],
    ['1 000', 1000, 'kg'],
    ['2,5', 2.5, 'kg'],
    ['3шт', 3, 'pcs'],
    ['3 dona', 3, 'pcs'],
    ['0.500', 0.5, 'kg'],
    ['1000.500', 1000.5, 'kg'],
    ['1 000 000', 1000000, 'kg'],
    ['1.000,5', 1000.5, 'kg'],
  ])('reads %s', (text, quantity, unit) => {
    expect(parseQuantityReply(text)).toEqual({ quantity, unit });
  });

  it.each([
    'abc',
    '0',
    '-5',
    '3 quti',
    '',
    '0.001',
    '0 500',
    '1000 500',
    '1 00',
    '1.000.5',
    '9'.repeat(400),
  ])('rejects "%s"', (text) => {
    expect(parseQuantityReply(text)).toBeNull();
  });
});
