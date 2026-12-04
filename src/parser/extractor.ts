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
    'items',
  ],
  properties: {
    isWarehouseRelease: { type: 'boolean' },
    clientQuery: { type: ['string', 'null'] },
    salespersonQuery: { type: ['string', 'null'] },
    saleDate: { type: ['string', 'null'] },
    deliveryAddress: { type: ['string', 'null'] },
    notes: { type: ['string', 'null'] },
    items: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['productQuery', 'quantity', 'discountPct'],
        properties: {
          productQuery: { type: 'string' },
          quantity: { type: 'number' },
          discountPct: { type: ['number', 'null'] },
        },
      },
    },
  },
};

export class AzureOpenAiReleaseExtractor implements ReleaseExtractor {
  private readonly deployment: string;
  private readonly createCompletion: CreateCompletionFn;

  constructor(options: AzureOpenAiExtractorOptions) {
    this.deployment = options.deployment;
    if (options.createCompletion) {
      this.createCompletion = options.createCompletion;
    } else {
      if (!options.endpoint || !options.apiKey || !options.apiVersion) {
        throw new Error(
          'AzureOpenAiReleaseExtractor requires endpoint, apiKey, and apiVersion when createCompletion is not injected',
        );
      }
      const client = new AzureOpenAI({
        endpoint: options.endpoint,
        apiKey: options.apiKey,
        apiVersion: options.apiVersion,
        deployment: options.deployment,
      });
      this.createCompletion = (req) => client.chat.completions.create(req);
    }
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
    'Rules:',
    '1. If the message is casual chat, greeting, question, or NOT reporting outgoing goods/sales, set isWarehouseRelease=false, all nullable fields to null, and items=[].',
    '2. If the message reports outgoing goods/a sale, set isWarehouseRelease=true and extract:',
    '   - clientQuery: client or company name mentioned (strip Uzbek suffixes like -ga/-ka/-qa/-dan/-uchun when clear, e.g. "Ali akaga" -> "Ali aka", "StroyServisga" -> "StroyServis"), or null if omitted.',
    '   - salespersonQuery: salesperson name or email if mentioned (e.g. "sotuvchi Sardor", "менежер Малика"), or null if omitted.',
    '   - saleDate: YYYY-MM-DD only if a specific date is explicitly mentioned in the message; otherwise null.',
    '   - deliveryAddress: delivery address if explicitly mentioned; otherwise null.',
    '   - notes: extra warehouse/gate/driver notes if present; otherwise null.',
    '   - items: each product with productQuery (clean product name/SKU without quantity/unit words), numeric quantity (> 0), and discountPct (0-100) or null.',
    '3. Do not invent missing fields. Payment method is always cash and does not need extraction.',
  ].join('\n');
}
