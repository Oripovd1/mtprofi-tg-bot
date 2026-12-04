import { z } from 'zod';
import {
  BotClientSchema,
  BotProductSchema,
  BotSaleSchema,
  ErpErrorBodySchema,
  SalespersonSchema,
  dataEnvelopeSchema,
  paginatedSchema,
  type BotClient,
  type BotProduct,
  type CreateSaleRequest,
  type CreateSaleResult,
  type Paginated,
  type Salesperson,
} from './types.js';

export interface ListQueryParams {
  search?: string;
  page?: number;
  pageSize?: number;
}

export interface ErpClient {
  getProducts(params?: ListQueryParams): Promise<Paginated<BotProduct>>;
  getClients(params?: ListQueryParams): Promise<Paginated<BotClient>>;
  getSalespeople(): Promise<Salesperson[]>;
  createSale(payload: CreateSaleRequest): Promise<CreateSaleResult>;
}

export class ErpApiError extends Error {
  readonly statusCode: number;
  readonly code: string | undefined;
  readonly params: Record<string, unknown> | undefined;

  constructor(
    statusCode: number,
    code: string | undefined,
    params: Record<string, unknown> | undefined,
    message: string,
  ) {
    super(message);
    this.name = 'ErpApiError';
    this.statusCode = statusCode;
    this.code = code;
    this.params = params;
  }
}

export interface HttpErpClientOptions {
  baseUrl: string;
  token: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  maxRetries?: number;
  retryDelayMs?: number;
}

const ProductsEnvelopeSchema = dataEnvelopeSchema(paginatedSchema(BotProductSchema));
const ClientsEnvelopeSchema = dataEnvelopeSchema(paginatedSchema(BotClientSchema));
const SalespeopleEnvelopeSchema = dataEnvelopeSchema(z.array(SalespersonSchema));
const SaleEnvelopeSchema = dataEnvelopeSchema(BotSaleSchema);

export class HttpErpClient implements ErpClient {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly retryDelayMs: number;

  constructor(options: HttpErpClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.token = options.token;
    this.fetchFn = options.fetchFn ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.maxRetries = options.maxRetries ?? 2;
    this.retryDelayMs = options.retryDelayMs ?? 300;
  }

  async getProducts(params: ListQueryParams = {}): Promise<Paginated<BotProduct>> {
    const query = buildQuery(params);
    return this.requestJson(`/bot/products${query}`, { method: 'GET' }, ProductsEnvelopeSchema);
  }

  async getClients(params: ListQueryParams = {}): Promise<Paginated<BotClient>> {
    const query = buildQuery(params);
    return this.requestJson(`/bot/clients${query}`, { method: 'GET' }, ClientsEnvelopeSchema);
  }

  async getSalespeople(): Promise<Salesperson[]> {
    return this.requestJson('/bot/salespeople', { method: 'GET' }, SalespeopleEnvelopeSchema);
  }

  async createSale(payload: CreateSaleRequest): Promise<CreateSaleResult> {
    const { data, status } = await this.requestJsonWithStatus(
      '/bot/sales',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'mtprofi',
        },
        body: JSON.stringify(payload),
      },
      SaleEnvelopeSchema,
    );

    return {
      sale: data,
      created: status === 201,
    };
  }

  private async requestJson<T>(
    path: string,
    init: RequestInit,
    envelopeSchema: z.ZodType<{ data: T }>,
  ): Promise<T> {
    const { data } = await this.requestJsonWithStatus(path, init, envelopeSchema);
    return data;
  }

  private async requestJsonWithStatus<T>(
    path: string,
    init: RequestInit,
    envelopeSchema: z.ZodType<{ data: T }>,
  ): Promise<{ data: T; status: number }> {
    const url = `${this.baseUrl}${path}`;
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${this.token}`);

    let attempt = 0;
    while (true) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), this.timeoutMs);

      try {
        const response = await this.fetchFn(url, {
          ...init,
          headers,
          signal: controller.signal,
        });

        if (response.ok) {
          const json: unknown = await response.json();
          const parsed = envelopeSchema.safeParse(json);
          if (!parsed.success) {
            throw new Error(`Invalid ERP response shape for ${path}: ${parsed.error.message}`);
          }
          return { data: parsed.data.data, status: response.status };
        }

        if (response.status >= 500 && attempt < this.maxRetries) {
          attempt += 1;
          await sleep(this.retryDelayMs * attempt);
          continue;
        }

        throw await parseErpError(response);
      } catch (error) {
        if (error instanceof ErpApiError) {
          throw error;
        }
        // Retry only transient network/abort failures; schema errors fail immediately.
        if (error instanceof Error && error.message.startsWith('Invalid ERP response shape')) {
          throw error;
        }
        if (attempt < this.maxRetries) {
          attempt += 1;
          await sleep(this.retryDelayMs * attempt);
          continue;
        }
        throw error;
      } finally {
        clearTimeout(timeout);
      }
    }
  }
}

function buildQuery(params: ListQueryParams): string {
  const searchParams = new URLSearchParams();
  if (params.search !== undefined && params.search.trim().length > 0) {
    searchParams.set('search', params.search.trim());
  }
  if (params.page !== undefined) {
    searchParams.set('page', String(params.page));
  }
  if (params.pageSize !== undefined) {
    searchParams.set('pageSize', String(params.pageSize));
  }
  const encoded = searchParams.toString();
  return encoded.length > 0 ? `?${encoded}` : '';
}

async function parseErpError(response: Response): Promise<ErpApiError> {
  let rawText = '';
  try {
    rawText = await response.text();
    const json: unknown = JSON.parse(rawText);
    const parsed = ErpErrorBodySchema.safeParse(json);
    if (parsed.success) {
      const messageText = Array.isArray(parsed.data.message)
        ? parsed.data.message.join(', ')
        : (parsed.data.message ?? parsed.data.error ?? response.statusText);
      return new ErpApiError(
        parsed.data.statusCode ?? response.status,
        parsed.data.code,
        parsed.data.params,
        messageText,
      );
    }
  } catch {
    // Non-JSON error body; fall through to status-based error.
  }

  return new ErpApiError(
    response.status,
    undefined,
    undefined,
    rawText || response.statusText || `HTTP ${response.status}`,
  );
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) {
    return Promise.resolve();
  }
  return new Promise((resolve) => setTimeout(resolve, ms));
}
