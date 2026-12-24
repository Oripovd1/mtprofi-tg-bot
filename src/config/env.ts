import { z } from 'zod';

const AllowedGroupIdsSchema = z
  .string()
  .trim()
  .min(1, 'must contain at least one Telegram group ID')
  .transform((raw, ctx): number[] => {
    const parts = raw
      .split(',')
      .map((part) => part.trim())
      .filter((part) => part.length > 0);

    if (parts.length === 0) {
      ctx.addIssue({
        code: 'custom',
        message: 'must contain at least one Telegram group ID',
      });
      return z.NEVER;
    }

    const ids: number[] = [];
    for (const part of parts) {
      if (!/^-?\d+$/.test(part)) {
        ctx.addIssue({
          code: 'custom',
          message: 'every group ID must be an integer',
        });
        return z.NEVER;
      }
      const parsed = Number(part);
      if (!Number.isSafeInteger(parsed)) {
        ctx.addIssue({
          code: 'custom',
          message: 'group ID out of safe integer range',
        });
        return z.NEVER;
      }
      ids.push(parsed);
    }

    return ids;
  });

const SalespersonMapSchema = z
  .string()
  .default('')
  .transform((raw, ctx): Map<number, string> => {
    const map = new Map<number, string>();
    for (const part of raw.split(',').map((p) => p.trim())) {
      if (part.length === 0) {
        continue;
      }
      const match = /^(\d+):([^\s:]+@[^\s:]+)$/.exec(part);
      if (!match?.[1] || !match[2]) {
        ctx.addIssue({ code: 'custom', message: 'entries must be <telegram user id>:<email>' });
        return z.NEVER;
      }
      map.set(Number(match[1]), match[2].toLowerCase());
    }
    return map;
  });

const RawEnvSchema = z.object({
  TELEGRAM_BOT_TOKEN: z.string().trim().min(1, 'is required'),
  TELEGRAM_WEBHOOK_SECRET: z.string().trim().min(1, 'is required'),
  ALLOWED_GROUP_IDS: AllowedGroupIdsSchema,
  ERP_API_BASE_URL: z
    .string()
    .trim()
    .pipe(z.url({ error: 'must be a valid URL' }))
    .transform((url) => url.replace(/\/+$/, '')),
  ERP_API_TOKEN: z.string().trim().min(1, 'is required'),
  AZURE_OPENAI_ENDPOINT: z
    .string()
    .trim()
    .pipe(z.url({ error: 'must be a valid URL' }))
    .transform((url) => url.replace(/\/+$/, '')),
  AZURE_OPENAI_API_KEY: z.string().trim().min(1, 'is required'),
  AZURE_OPENAI_DEPLOYMENT: z.string().trim().min(1, 'is required'),
  AZURE_OPENAI_API_VERSION: z.string().trim().min(1).default('2024-10-21'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  TZ: z.string().trim().min(1).default('Asia/Tashkent'),
  DRAFT_TTL_HOURS: z.coerce.number().positive().default(24),
  TELEGRAM_SALESPERSONS: SalespersonMapSchema,
});

export interface AppConfig {
  readonly telegramBotToken: string;
  readonly telegramWebhookSecret: string;
  readonly allowedGroupIds: readonly number[];
  readonly erpApiBaseUrl: string;
  readonly erpApiToken: string;
  readonly azureOpenAiEndpoint: string;
  readonly azureOpenAiApiKey: string;
  readonly azureOpenAiDeployment: string;
  readonly azureOpenAiApiVersion: string;
  readonly port: number;
  readonly tz: string;
  readonly draftTtlMs: number;
  readonly salespersonByTelegramId: ReadonlyMap<number, string>;
}

/**
 * Validates and normalizes process environment variables without exposing secret values on error.
 */
export function parseEnv(raw: Record<string, string | undefined>): AppConfig {
  const result = RawEnvSchema.safeParse(raw);
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.join('.') || 'ENV'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${details}`);
  }

  const env = result.data;
  return {
    telegramBotToken: env.TELEGRAM_BOT_TOKEN,
    telegramWebhookSecret: env.TELEGRAM_WEBHOOK_SECRET,
    allowedGroupIds: env.ALLOWED_GROUP_IDS,
    erpApiBaseUrl: env.ERP_API_BASE_URL,
    erpApiToken: env.ERP_API_TOKEN,
    azureOpenAiEndpoint: env.AZURE_OPENAI_ENDPOINT,
    azureOpenAiApiKey: env.AZURE_OPENAI_API_KEY,
    azureOpenAiDeployment: env.AZURE_OPENAI_DEPLOYMENT,
    azureOpenAiApiVersion: env.AZURE_OPENAI_API_VERSION,
    port: env.PORT,
    tz: env.TZ,
    draftTtlMs: env.DRAFT_TTL_HOURS * 60 * 60 * 1000,
    salespersonByTelegramId: env.TELEGRAM_SALESPERSONS,
  };
}

export function loadEnv(): AppConfig {
  return parseEnv(process.env);
}
