import type { BotClient, BotProduct, Salesperson } from './types.js';

const CYRILLIC_TO_LATIN_MAP: Record<string, string> = {
  а: 'a',
  б: 'b',
  в: 'v',
  г: 'g',
  д: 'd',
  е: 'e',
  ё: 'yo',
  ж: 'j',
  з: 'z',
  и: 'i',
  й: 'y',
  к: 'k',
  л: 'l',
  м: 'm',
  н: 'n',
  о: 'o',
  п: 'p',
  р: 'r',
  с: 's',
  т: 't',
  у: 'u',
  ф: 'f',
  х: 'x',
  ц: 'ts',
  ч: 'ch',
  ш: 'sh',
  щ: 'sh',
  ъ: '',
  ы: 'i',
  ь: '',
  э: 'e',
  ю: 'yu',
  я: 'ya',
  ў: "o'",
  қ: 'q',
  ғ: "g'",
  ҳ: 'h',
  А: 'A',
  Б: 'B',
  В: 'V',
  Г: 'G',
  Д: 'D',
  Е: 'E',
  Ё: 'Yo',
  Ж: 'J',
  З: 'Z',
  И: 'I',
  Й: 'Y',
  К: 'K',
  Л: 'L',
  М: 'M',
  Н: 'N',
  О: 'O',
  П: 'P',
  Р: 'R',
  С: 'S',
  Т: 'T',
  У: 'U',
  Ф: 'F',
  Х: 'X',
  Ц: 'Ts',
  Ч: 'Ch',
  Ш: 'Sh',
  Щ: 'Sh',
  Ъ: '',
  Ы: 'I',
  Ь: '',
  Э: 'E',
  Ю: 'Yu',
  Я: 'Ya',
  Ў: "O'",
  Қ: 'Q',
  Ғ: "G'",
  Ҳ: 'H',
};

/**
 * Transliterates Uzbek Cyrillic text to Uzbek Latin script.
 */
export function cyrillicToLatin(text: string): string {
  let out = '';
  for (const ch of text) {
    out += CYRILLIC_TO_LATIN_MAP[ch] ?? ch;
  }
  return out;
}

/**
 * Normalizes Latin or Cyrillic text for script-insensitive comparison.
 */
export function normalizeForMatch(text: string): string {
  return cyrillicToLatin(text)
    .toLowerCase()
    .replace(/['`’ʻʼ"]/g, '')
    .replace(/[^a-z0-9%]+/g, ' ')
    .trim();
}

export type ClientMatchResult =
  | { status: 'resolved'; client: BotClient }
  | { status: 'ambiguous'; candidates: BotClient[] }
  | { status: 'not_found' };

export function exactClientMatches(query: string, candidates: BotClient[]): BotClient[] {
  const normalized = normalizeForMatch(query);
  return candidates.filter(
    (client) =>
      normalizeForMatch(client.name) === normalized ||
      (client.companyName !== null && normalizeForMatch(client.companyName) === normalized),
  );
}

export function matchClients(query: string, candidates: BotClient[]): ClientMatchResult {
  if (candidates.length === 0) {
    return { status: 'not_found' };
  }

  const exactMatches = exactClientMatches(query, candidates);

  if (exactMatches.length === 1 && exactMatches[0]) {
    return { status: 'resolved', client: exactMatches[0] };
  }
  if (candidates.length === 1 && candidates[0]) {
    return { status: 'resolved', client: candidates[0] };
  }

  return { status: 'ambiguous', candidates: candidates.slice(0, 8) };
}

/**
 * What the group calls products, mapped to their ERP catalog names.
 */
export const PRODUCT_NICKNAMES: ReadonlyArray<{ nicknames: string[]; products: string[] }> = [
  { nicknames: ['Пена', 'До дойка'], products: ['Oxy Foam'] },
  { nicknames: ['ЗЦМ'], products: ['Евролак Грин'] },
  { nicknames: ['Кислота'], products: ['Clean SW'] },
  { nicknames: ['Щелоч', 'Щелочной'], products: ['Supper Clean AW', 'Star Clean AW'] },
  { nicknames: ['50х'], products: ['Effective Barrier 50x'] },
  { nicknames: ['Йод 25и'], products: ['Barrier 25i'] },
  { nicknames: ['Биотин Хефе'], products: ['Лир Биотин Актив Хефе'] },
];

/** `normalizeForMatch` that also ignores the group's ю/u and х/h spelling differences. */
function looseKey(text: string): string {
  return normalizeForMatch(text).replace(/yu/g, 'u').replace(/x/g, 'h');
}

/**
 * Finds catalog products by nickname, or by whole words of the name, ignoring spaces
 * ("Панзенфит" is "Лимукра Панзен Фит").
 */
export function catalogProductMatches(query: string, catalog: BotProduct[]): BotProduct[] {
  const key = looseKey(query);
  const wanted = key.replace(/ /g, '');
  if (!wanted) {
    return [];
  }

  const aliases = PRODUCT_NICKNAMES.find((entry) =>
    entry.nicknames.some((nickname) => looseKey(nickname) === key),
  );
  if (aliases) {
    const names = new Set(aliases.products.map(looseKey));
    const found = catalog.filter((product) => names.has(looseKey(product.name)));
    if (found.length > 0) {
      return found;
    }
  }

  return catalog.filter((product) => {
    const words = looseKey(product.name).split(' ');
    return words.some((_word, start) =>
      words.slice(start).some((_end, i) => words.slice(start, start + i + 1).join('') === wanted),
    );
  });
}

export type ProductMatchResult =
  | { status: 'resolved'; product: BotProduct }
  | { status: 'no_price'; product: BotProduct }
  | { status: 'ambiguous'; candidates: BotProduct[] }
  | { status: 'not_found' };

export function exactProductMatches(query: string, candidates: BotProduct[]): BotProduct[] {
  const trimmed = query.trim();
  const normalized = normalizeForMatch(trimmed);
  return candidates.filter(
    (product) =>
      String(product.id) === trimmed ||
      (product.sku !== null && normalizeForMatch(product.sku) === normalized) ||
      normalizeForMatch(product.name) === normalized,
  );
}

export function matchProducts(query: string, candidates: BotProduct[]): ProductMatchResult {
  if (candidates.length === 0) {
    return { status: 'not_found' };
  }

  const exactMatches = exactProductMatches(query, candidates);

  const picked =
    exactMatches.length === 1
      ? exactMatches[0]
      : candidates.length === 1
        ? candidates[0]
        : undefined;

  if (picked) {
    if (picked.price === null) {
      return { status: 'no_price', product: picked };
    }
    return { status: 'resolved', product: picked };
  }

  return { status: 'ambiguous', candidates: candidates.slice(0, 8) };
}

export type SalespersonMatchResult =
  | { status: 'resolved'; salesperson: Salesperson }
  | { status: 'ambiguous'; candidates: Salesperson[] }
  | { status: 'not_found' };

export function matchSalespeople(
  query: string,
  salespeople: Salesperson[],
): SalespersonMatchResult {
  const normalizedQuery = normalizeForMatch(query);
  if (normalizedQuery.length === 0) {
    return { status: 'not_found' };
  }

  const queryTokens = normalizedQuery.split(' ').filter((t) => t.length > 0);
  const exactMatches: Salesperson[] = [];
  const partialMatches: Salesperson[] = [];

  for (const person of salespeople) {
    const emailLower = person.email.toLowerCase();
    const localPart = emailLower.split('@')[0] ?? emailLower;
    const normalizedLocal = normalizeForMatch(localPart);
    const localTokens = normalizedLocal.split(' ').filter((t) => t.length > 0);

    if (emailLower === query.trim().toLowerCase() || normalizedLocal === normalizedQuery) {
      exactMatches.push(person);
      continue;
    }

    if (
      localTokens.some((token) => queryTokens.includes(token)) ||
      queryTokens.every((qt) => localTokens.some((lt) => lt.includes(qt)))
    ) {
      partialMatches.push(person);
    }
  }

  if (exactMatches.length === 1 && exactMatches[0]) {
    return { status: 'resolved', salesperson: exactMatches[0] };
  }
  if (exactMatches.length > 1) {
    return { status: 'ambiguous', candidates: exactMatches.slice(0, 8) };
  }
  if (partialMatches.length === 1 && partialMatches[0]) {
    return { status: 'resolved', salesperson: partialMatches[0] };
  }
  if (partialMatches.length > 1) {
    return { status: 'ambiguous', candidates: partialMatches.slice(0, 8) };
  }

  return { status: 'not_found' };
}
