import { describe, expect, it, vi } from 'vitest';
import { AzureOpenAiReleaseExtractor, ReleaseExtractionError } from '../../src/parser/extractor.js';
import { ExtractedReleaseSchema } from '../../src/parser/schema.js';

describe('ExtractedReleaseSchema', () => {
  it('accepts valid Uzbek warehouse release payload', () => {
    const parsed = ExtractedReleaseSchema.parse({
      isWarehouseRelease: true,
      clientQuery: 'Ali aka',
      salespersonQuery: 'Sardor',
      saleDate: '2026-12-05',
      deliveryAddress: null,
      notes: '2-darvoza',
      items: [{ productQuery: 'Milk powder 26%', quantity: 10, discountPct: 5 }],
    });

    expect(parsed.isWarehouseRelease).toBe(true);
    expect(parsed.items[0]?.quantity).toBe(10);
  });

  it('rejects non-positive quantities, invalid dates, and >200 items', () => {
    expect(() =>
      ExtractedReleaseSchema.parse({
        isWarehouseRelease: true,
        clientQuery: 'Ali',
        salespersonQuery: null,
        saleDate: null,
        deliveryAddress: null,
        notes: null,
        items: [{ productQuery: 'MP-26', quantity: 0 }],
      }),
    ).toThrow();

    expect(() =>
      ExtractedReleaseSchema.parse({
        isWarehouseRelease: true,
        clientQuery: 'Ali',
        salespersonQuery: null,
        saleDate: '05-12-2026',
        deliveryAddress: null,
        notes: null,
        items: [{ productQuery: 'MP-26', quantity: 1 }],
      }),
    ).toThrow();

    const tooManyItems = Array.from({ length: 201 }, (_, i) => ({
      productQuery: `Product ${i}`,
      quantity: 1,
    }));
    expect(() =>
      ExtractedReleaseSchema.parse({
        isWarehouseRelease: true,
        clientQuery: 'Ali',
        salespersonQuery: null,
        saleDate: null,
        deliveryAddress: null,
        notes: null,
        items: tooManyItems,
      }),
    ).toThrow();
  });

  it('accepts a line with a price but no quantity, and a payment note', () => {
    const parsed = ExtractedReleaseSchema.parse({
      isWarehouseRelease: true,
      clientQuery: 'Алфа ферма',
      salespersonQuery: null,
      saleDate: '2026-12-23',
      deliveryAddress: null,
      notes: null,
      paymentNote: 'Перечисление',
      items: [
        { productQuery: 'Куфит300', quantity: null, unit: null, unitPrice: 26500, priceUnit: null },
      ],
    });

    expect(parsed.items[0]).toMatchObject({ quantity: null, unitPrice: 26500 });
    expect(parsed.paymentNote).toBe('Перечисление');
  });
});

describe('AzureOpenAiReleaseExtractor', () => {
  it('extracts Uzbek Cyrillic release message using strict json_schema output', async () => {
    const createCompletion = vi.fn().mockResolvedValue({
      choices: [
        {
          message: {
            content: JSON.stringify({
              isWarehouseRelease: true,
              clientQuery: 'Али ака',
              salespersonQuery: 'Сардор',
              saleDate: null,
              deliveryAddress: null,
              notes: null,
              items: [{ productQuery: 'сут кукуни 26%', quantity: 10, discountPct: null }],
            }),
          },
        },
      ],
    });

    const extractor = new AzureOpenAiReleaseExtractor({
      deployment: 'gpt-4o-mini',
      createCompletion,
    });

    const result = await extractor.extract('Али акага 10 та сут кукуни 26% кетди, сотувчи Сардор', {
      referenceDate: '2026-12-05',
    });

    expect(result.isWarehouseRelease).toBe(true);
    expect(result.clientQuery).toBe('Али ака');
    expect(result.salespersonQuery).toBe('Сардор');
    expect(result.items).toEqual([
      {
        productQuery: 'сут кукуни 26%',
        quantity: 10,
        unit: null,
        unitPrice: null,
        priceUnit: null,
        discountPct: undefined,
      },
    ]);

    const callArg = createCompletion.mock.calls[0]?.[0] as {
      model: string;
      response_format: { type: string; json_schema: { strict: boolean } };
      messages: Array<{ role: string; content: string }>;
    };
    expect(callArg.model).toBe('gpt-4o-mini');
    expect(callArg.response_format.type).toBe('json_schema');
    expect(callArg.response_format.json_schema.strict).toBe(true);
    expect(callArg.messages[0]?.content).toContain('2026-12-05');
  });

  it('classifies casual Uzbek Latin chat as non-release', async () => {
    const createCompletion = vi.fn().mockResolvedValue({
      choices: [
        {
          message: {
            content: JSON.stringify({
              isWarehouseRelease: false,
              clientQuery: null,
              salespersonQuery: null,
              saleDate: null,
              deliveryAddress: null,
              notes: null,
              items: [],
            }),
          },
        },
      ],
    });

    const extractor = new AzureOpenAiReleaseExtractor({
      deployment: 'gpt-4o-mini',
      createCompletion,
    });

    const result = await extractor.extract('Assalomu alaykum, bugun tushlik nechada?');
    expect(result.isWarehouseRelease).toBe(false);
    expect(result.items).toEqual([]);
  });

  it('throws ReleaseExtractionError on invalid JSON or empty completion', async () => {
    const createCompletion = vi.fn().mockResolvedValue({
      choices: [{ message: { content: 'not-json' } }],
    });

    const extractor = new AzureOpenAiReleaseExtractor({
      deployment: 'gpt-4o-mini',
      createCompletion,
    });

    await expect(extractor.extract('test')).rejects.toBeInstanceOf(ReleaseExtractionError);
  });

  it('returns non-release for whitespace-only messages without calling LLM', async () => {
    const createCompletion = vi.fn();
    const extractor = new AzureOpenAiReleaseExtractor({
      deployment: 'gpt-4o-mini',
      createCompletion,
    });

    const result = await extractor.extract('   ');
    expect(result.isWarehouseRelease).toBe(false);
    expect(createCompletion).not.toHaveBeenCalled();
  });

  it('throws ReleaseExtractionError on schema mismatch or empty choice content', async () => {
    const createCompletion = vi
      .fn()
      .mockResolvedValueOnce({ choices: [{ message: { content: null } }] })
      .mockResolvedValueOnce({
        choices: [{ message: { content: JSON.stringify({ isWarehouseRelease: true }) } }],
      });

    const extractor = new AzureOpenAiReleaseExtractor({
      deployment: 'gpt-4o-mini',
      createCompletion,
    });

    await expect(extractor.extract('test')).rejects.toBeInstanceOf(ReleaseExtractionError);
    await expect(extractor.extract('test')).rejects.toBeInstanceOf(ReleaseExtractionError);
  });

  it('requires endpoint/apiKey/apiVersion when createCompletion is not injected', () => {
    expect(() => new AzureOpenAiReleaseExtractor({ deployment: 'gpt-4o-mini' })).toThrow();
  });
});
