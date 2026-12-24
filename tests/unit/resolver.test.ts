import { describe, expect, it, vi } from 'vitest';
import { AzureOpenAiCatalogResolver } from '../../src/parser/resolver.js';

const request = {
  clientQuery: 'Алфа ферма',
  productQueries: ['Пена', 'Номаълум'],
  clients: [{ id: 1, name: 'Alfa Farm', companyName: null, phone: '+998900000000' }],
  products: [{ id: 7, name: 'Oxy Foam', sku: null }],
};

function completionWith(content: string | null) {
  return vi.fn().mockResolvedValue({ choices: [{ message: { content } }] });
}

describe('AzureOpenAiCatalogResolver', () => {
  it('drops unknown ids, aligns results with queries and sends no phone numbers', async () => {
    const createCompletion = completionWith(
      JSON.stringify({ clientIds: [1, 99], products: [{ index: 0, ids: [7, 7, 42] }] }),
    );
    const resolver = new AzureOpenAiCatalogResolver({ deployment: 'd', createCompletion });

    await expect(resolver.resolve(request)).resolves.toEqual({
      clientIds: [1],
      productIds: [[7], []],
    });
    expect(JSON.stringify(createCompletion.mock.calls[0]?.[0])).not.toContain('+998900000000');
  });

  it('throws on empty or malformed output', async () => {
    for (const content of [null, 'nope', '{}']) {
      const resolver = new AzureOpenAiCatalogResolver({
        deployment: 'd',
        createCompletion: completionWith(content),
      });
      await expect(resolver.resolve(request)).rejects.toThrow();
    }
  });
});
