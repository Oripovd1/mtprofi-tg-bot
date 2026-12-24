import { AzureOpenAI } from 'openai';
import { ExtractedReleaseSchema, type ExtractedRelease } from './schema.js';

export interface ExtractOptions {
  referenceDate?: string;
}

export interface ReleaseExtractor {
  extract(messageText: string, options?: ExtractOptions): Promise<ExtractedRelease>;
}

export class ReleaseExtractionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReleaseExtractionError';
  }
}

export interface CompletionRequest {
  model: string;
  temperature: number;
  messages: Array<{ role: 'system' | 'user'; content: string }>;
  response_format: {
    type: 'json_schema';
    json_schema: {
      name: string;
      strict: true;
      schema: Record<string, unknown>;
    };
  };
}

export interface CompletionResponse {
  choices: Array<{
    message: {
      content: string | null;
    };
  }>;
}

export type CreateCompletionFn = (request: CompletionRequest) => Promise<CompletionResponse>;

export interface AzureOpenAiExtractorOptions {
  deployment: string;
  endpoint?: string;
  apiKey?: string;
  apiVersion?: string;
  createCompletion?: CreateCompletionFn;
}

const WAREHOUSE_RELEASE_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: [
    'isWarehouseRelease',
    'clientQuery',
    'salespersonQuery',
    'saleDate',
    'deliveryAddress',
    'notes',
    'paymentNote',
    'items',
  ],
  properties: {
    isWarehouseRelease: { type: 'boolean' },
    clientQuery: { type: ['string', 'null'] },
    salespersonQuery: { type: ['string', 'null'] },
    saleDate: { type: ['string', 'null'] },
    deliveryAddress: { type: ['string', 'null'] },
    notes: { type: ['string', 'null'] },
    paymentNote: { type: ['string', 'null'] },
    items: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['productQuery', 'quantity', 'unit', 'unitPrice', 'priceUnit', 'discountPct'],
        properties: {
          productQuery: { type: 'string' },
          quantity: { type: ['number', 'null'] },
          unit: { type: ['string', 'null'], enum: ['kg', 'pcs', null] },
          unitPrice: { type: ['number', 'null'] },
          priceUnit: { type: ['string', 'null'], enum: ['kg', 'pcs', null] },
          discountPct: { type: ['number', 'null'] },
        },
      },
    },
  },
};

export function createAzureCompletion(options: AzureOpenAiExtractorOptions): CreateCompletionFn {
  if (options.createCompletion) {
    return options.createCompletion;
  }
  if (!options.endpoint || !options.apiKey || !options.apiVersion) {
    throw new Error(
      'Azure OpenAI requires endpoint, apiKey, and apiVersion when createCompletion is not injected',
    );
  }
  const client = new AzureOpenAI({
    endpoint: options.endpoint,
    apiKey: options.apiKey,
    apiVersion: options.apiVersion,
    deployment: options.deployment,
  });
  return (req) => client.chat.completions.create(req);
}

export class AzureOpenAiReleaseExtractor implements ReleaseExtractor {
  private readonly deployment: string;
  private readonly createCompletion: CreateCompletionFn;

  constructor(options: AzureOpenAiExtractorOptions) {
    this.deployment = options.deployment;
    this.createCompletion = createAzureCompletion(options);
  }

  async extract(messageText: string, options: ExtractOptions = {}): Promise<ExtractedRelease> {
    const trimmed = messageText.trim();
    if (trimmed.length === 0) {
      return {
        isWarehouseRelease: false,
        clientQuery: null,
        salespersonQuery: null,
        saleDate: null,
        deliveryAddress: null,
        notes: null,
        paymentNote: null,
        items: [],
      };
    }

    const systemPrompt = buildSystemPrompt(options.referenceDate);
    const completion = await this.createCompletion({
      model: this.deployment,
      temperature: 0,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: trimmed },
      ],
      response_format: {
        type: 'json_schema',
        json_schema: {
          name: 'warehouse_release',
          strict: true,
          schema: WAREHOUSE_RELEASE_JSON_SCHEMA,
        },
      },
    });

    const content = completion.choices[0]?.message.content;
    if (!content) {
      throw new ReleaseExtractionError('Azure OpenAI returned an empty completion');
    }

    let rawJson: unknown;
    try {
      rawJson = JSON.parse(content);
    } catch {
      throw new ReleaseExtractionError('Azure OpenAI returned invalid JSON');
    }

    const parsed = ExtractedReleaseSchema.safeParse(rawJson);
    if (!parsed.success) {
      throw new ReleaseExtractionError(
        `Extracted payload failed validation: ${parsed.error.message}`,
      );
    }

    return parsed.data;
  }
}

function buildSystemPrompt(referenceDate?: string): string {
  const dateContext = referenceDate
    ? `Today's reference date (Asia/Tashkent) is ${referenceDate}.`
    : 'Resolve relative dates only if explicitly stated.';

  return [
    'You extract structured warehouse release (goods outgoing / sotuv / chiqim) data from Uzbek (Latin and Cyrillic) Telegram group messages.',
    dateContext,
    'A typical release message is: a date (DD.MM.YYYY), the client name, numbered or dashed product lines with quantity and unit price, then payment, loading and delivery remarks. Such a message is a release even without a word meaning "sold".',
    'Rules:',
    '1. Casual chat, greetings and questions: isWarehouseRelease=false, nullable fields null, items=[].',
    '2. For a release set isWarehouseRelease=true and extract:',
    '   - clientQuery: the client or company, usually the line after the date. Strip suffixes like -ga/-ka/-dan when clear. Null if absent.',
    '   - salespersonQuery: only when someone is named as the seller or owner of the client, e.g. "sotuvchi Sardor" or "Бекзодни клиенти" -> "Бекзод". People who loaded or delivered goods, or received money, are NOT salespeople.',
    '   - saleDate: convert the written date to YYYY-MM-DD, even if it is not today; null if no date is written.',
    '   - deliveryAddress: only a real address. A delivery method or courier ("Доставка яндекс") is not an address.',
    '   - paymentNote: the payment wording copied verbatim (e.g. "Перечисление", "Пули нахт", "пули мани картамга ташади"); null if absent.',
    '   - notes: other remarks verbatim (who loaded, delivery method, cash kept for expenses); null if none.',
    '3. Each item:',
    '   - productQuery: the product name or nickname without quantity, unit or price.',
    '   - quantity and unit: "300кг" -> 300, "kg"; "3шт" or "8 шт" -> 3 or 8, "pcs". If no quantity is written, both null.',
    '   - A number glued to a name is part of the name: "Куфит300 26.500" is product "Куфит300", quantity null, unitPrice 26500. "50х" and "25и" are also part of names.',
    '   - unitPrice: price per unit. "26.500", "470 000" and "48 000" mean 26500, 470000 and 48000.',
    '   - priceUnit: "kg" or "pcs" only if written next to the price ("сум/кг", "сум/шт"); otherwise null.',
    '   - discountPct: only an explicitly written discount (0-100); otherwise null.',
    '4. Do not invent missing values.',
    'Example: "05.03.2026\\nАлфа ферма\\n1. Куфит300 26.500\\n2. Пена 3шт 470.000\\nПеречисление\\nОтгрузил грузчик" -> saleDate "2026-03-05", clientQuery "Алфа ферма", items [{Куфит300, quantity null, unit null, unitPrice 26500}, {Пена, 3, pcs, unitPrice 470000}], paymentNote "Перечисление", notes "Отгрузил грузчик".',
  ].join('\n');
}
