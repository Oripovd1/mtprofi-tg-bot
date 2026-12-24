import type { ListQueryParams } from './client.js';
import type { Paginated } from './types.js';

export async function fetchAll<T>(
  getPage: (params: ListQueryParams) => Promise<Paginated<T>>,
): Promise<T[]> {
  const all: T[] = [];
  for (let page = 1; ; page += 1) {
    const result = await getPage({ page, pageSize: 100 });
    all.push(...result.items);
    if (result.items.length === 0 || all.length >= result.total) {
      return all;
    }
  }
}
