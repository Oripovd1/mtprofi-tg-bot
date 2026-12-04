import { describe, expect, it } from 'vitest';
import {
  cyrillicToLatin,
  matchClients,
  matchProducts,
  matchSalespeople,
} from '../../src/erp/matcher.js';
import type { BotClient, BotProduct, Salesperson } from '../../src/erp/types.js';

const sampleProducts: BotProduct[] = [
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
  {
    id: 58,
    name: 'Milk powder 1.5%',
    sku: 'MP-15',
    manufacturer: { id: 3, name: 'Lacto' },
    unit: { id: 1, code: 'kg', name: 'kg' },
    packSize: '25.00',
    packPrice: null,
    price: null,
  },
];

const sampleClients: BotClient[] = [
  {
    id: 12,
    name: 'Aziz Karimov',
    companyName: 'Karimov Foods',
    phone: '+998901234567',
    address: 'Tashkent',
  },
  {
    id: 15,
    name: 'Azizbek Tursunov',
    companyName: 'Tursunov Savdo',
    phone: null,
    address: null,
  },
];

const sampleSalespeople: Salesperson[] = [
  { id: 4, email: 'sardor@mtprofi.uz' },
  { id: 9, email: 'malika.aliyeva@mtprofi.uz' },
  { id: 10, email: 'malika.karimova@mtprofi.uz' },
];

describe('cyrillicToLatin', () => {
  it('transliterates Uzbek Cyrillic words into Latin', () => {
    expect(cyrillicToLatin('Сардор')).toBe('Sardor');
    expect(cyrillicToLatin('Ғанишер Ўктамов')).toBe("G'anisher O'ktamov");
  });
});

describe('matchClients', () => {
  it('resolves exact name or company match even across Cyrillic/Latin', () => {
    const result = matchClients('Азиз Каримов', sampleClients);
    expect(result).toEqual({ status: 'resolved', client: sampleClients[0] });
  });

  it('returns ambiguous when multiple candidates match partially', () => {
    const result = matchClients('Aziz', sampleClients);
    expect(result.status).toBe('ambiguous');
    if (result.status === 'ambiguous') {
      expect(result.candidates).toHaveLength(2);
    }
  });

  it('returns not_found when candidates list is empty', () => {
    expect(matchClients('Unknown', [])).toEqual({ status: 'not_found' });
  });
});

describe('matchProducts', () => {
  it('resolves exact SKU match with active price', () => {
    const result = matchProducts('mp-26', sampleProducts);
    expect(result).toEqual({ status: 'resolved', product: sampleProducts[0] });
  });

  it('flags no_price when matched product has price: null', () => {
    const result = matchProducts('MP-15', sampleProducts);
    expect(result).toEqual({ status: 'no_price', product: sampleProducts[1] });
  });

  it('returns ambiguous when multiple products share a partial query', () => {
    const result = matchProducts('Milk powder', sampleProducts);
    expect(result.status).toBe('ambiguous');
  });
});

describe('matchSalespeople', () => {
  it('matches Cyrillic salesperson name to email local-part', () => {
    const result = matchSalespeople('Сардор', sampleSalespeople);
    expect(result).toEqual({ status: 'resolved', salesperson: sampleSalespeople[0] });
  });

  it('returns ambiguous when multiple salespeople match a first name', () => {
    const result = matchSalespeople('Malika', sampleSalespeople);
    expect(result.status).toBe('ambiguous');
    if (result.status === 'ambiguous') {
      expect(result.candidates).toHaveLength(2);
    }
  });

  it('returns not_found when no salesperson matches', () => {
    expect(matchSalespeople('Bobur', sampleSalespeople)).toEqual({ status: 'not_found' });
  });
});
