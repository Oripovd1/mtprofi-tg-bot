import { describe, expect, it, vi } from 'vitest';
import { fetchAll } from '../../src/erp/catalog.js';

describe('fetchAll', () => {
  it('reads every page until the total is reached', async () => {
    const getPage = vi
      .fn()
      .mockResolvedValueOnce({ items: [1, 2], total: 3 })
      .mockResolvedValueOnce({ items: [3], total: 3 });

    await expect(fetchAll(getPage)).resolves.toEqual([1, 2, 3]);
    expect(getPage.mock.calls).toEqual([
      [{ page: 1, pageSize: 100 }],
      [{ page: 2, pageSize: 100 }],
    ]);
  });

  it('stops on an empty page even if the total was not reached', async () => {
    const getPage = vi
      .fn()
      .mockResolvedValueOnce({ items: [1], total: 5 })
      .mockResolvedValueOnce({ items: [], total: 5 });

    await expect(fetchAll(getPage)).resolves.toEqual([1]);
    expect(getPage).toHaveBeenCalledTimes(2);
  });
});
