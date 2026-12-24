import type { BotProduct } from './types.js';

export type UnitKind = 'kg' | 'pcs';

export interface LineInput {
  quantity: number | null;
  unit: UnitKind | null;
  unitPrice: number | null;
  /** Fixed from the original message; a quantity reply must not change it. */
  priceUnit: UnitKind;
  discountPct?: number;
}

export type PriceWarning = 'higher' | 'too_low';

export interface LineCalculation {
  quantityKg: number | null;
  discountPct: number;
  erpPrice: number | null;
  warning?: PriceWarning;
}

const MAX_CALCULATED_DISCOUNT_PCT = 20;
// Dot-grouped numbers take only a comma as decimal point, so "1.000.5" is rejected.
const THOUSANDS_GROUPED = /^[1-9]\d{0,2}(?:(?: \d{3})+(?=$|[.,])|(?:\.\d{3})+(?=$|,))/;

export function calculateLine(
  line: LineInput,
  product: Pick<BotProduct, 'price' | 'packSize'>,
): LineCalculation {
  const packSize = toNumber(product.packSize);
  const price = toNumber(product.price);

  let quantityKg: number | null = null;
  if (line.quantity !== null && line.unit === 'kg') {
    quantityKg = line.quantity;
  } else if (line.quantity !== null && line.unit === 'pcs' && packSize !== null) {
    quantityKg = round2(line.quantity * packSize);
  }

  // The ERP charges `price` per kg, so `packPrice` would give a wrong discount.
  let erpPrice = price;
  if (line.priceUnit === 'pcs') {
    erpPrice = price !== null && packSize !== null ? round2(price * packSize) : null;
  }

  const base = { quantityKg, erpPrice };
  if (line.discountPct !== undefined) {
    return { ...base, discountPct: line.discountPct };
  }
  if (line.unitPrice === null || erpPrice === null || line.unitPrice === erpPrice) {
    return { ...base, discountPct: 0 };
  }
  if (line.unitPrice > erpPrice) {
    return { ...base, discountPct: 0, warning: 'higher' };
  }
  const discountPct = round2((1 - line.unitPrice / erpPrice) * 100);
  if (discountPct > MAX_CALCULATED_DISCOUNT_PCT) {
    return { ...base, discountPct: 0, warning: 'too_low' };
  }
  return { ...base, discountPct };
}

export function parseQuantityReply(text: string): { quantity: number; unit: UnitKind } | null {
  const match = /^\s*(\d[\d .,]*?)\s*(кг|kg|шт|sht|дона|dona)?\.?\s*$/iu.exec(text);
  if (!match?.[1]) {
    return null;
  }
  const digits = match[1]
    .replace(THOUSANDS_GROUPED, (grouped) => grouped.replace(/[ .]/g, ''))
    .replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(digits)) {
    return null;
  }
  const quantity = round2(Number(digits));
  if (!Number.isFinite(quantity) || quantity <= 0) {
    return null;
  }
  const suffix = match[2]?.toLowerCase();
  return { quantity, unit: !suffix || suffix === 'кг' || suffix === 'kg' ? 'kg' : 'pcs' };
}

function toNumber(value: string | null): number | null {
  return value === null ? null : Number(value);
}

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}
