import { describe, expect, it } from 'vitest';
import { parseEnv } from '../../src/config/env.js';

const validEnv = {
  TELEGRAM_BOT_TOKEN: '123456:ABC-DEF',
  TELEGRAM_WEBHOOK_SECRET: 'secret_token_123',
  ALLOWED_GROUP_IDS: '-1001234567890, -1009876543210',
  ERP_API_BASE_URL: 'https://api.mtprofi.example.com/api/v1/',
  ERP_API_TOKEN: 'erp-secret-token',
  AZURE_OPENAI_ENDPOINT: 'https://mtprofi.openai.azure.com',
  AZURE_OPENAI_API_KEY: 'azure-secret-key',
  AZURE_OPENAI_DEPLOYMENT: 'gpt-4o-mini',
};

describe('parseEnv', () => {
  it('parses valid environment variables with defaults', () => {
    const config = parseEnv(validEnv);

    expect(config.telegramBotToken).toBe('123456:ABC-DEF');
    expect(config.telegramWebhookSecret).toBe('secret_token_123');
    expect(config.allowedGroupIds).toEqual([-1001234567890, -1009876543210]);
    expect(config.erpApiBaseUrl).toBe('https://api.mtprofi.example.com/api/v1');
    expect(config.erpApiToken).toBe('erp-secret-token');
    expect(config.azureOpenAiEndpoint).toBe('https://mtprofi.openai.azure.com');
    expect(config.azureOpenAiApiKey).toBe('azure-secret-key');
    expect(config.azureOpenAiDeployment).toBe('gpt-4o-mini');
    expect(config.azureOpenAiApiVersion).toBe('2024-10-21');
    expect(config.port).toBe(3000);
    expect(config.tz).toBe('Asia/Tashkent');
    expect(config.draftTtlMs).toBe(24 * 60 * 60 * 1000);
  });

  it('parses custom PORT, TZ, AZURE_OPENAI_API_VERSION, and DRAFT_TTL_HOURS', () => {
    const config = parseEnv({
      ...validEnv,
      PORT: '8080',
      TZ: 'Asia/Samarkand',
      AZURE_OPENAI_API_VERSION: '2025-01-01-preview',
      DRAFT_TTL_HOURS: '12',
    });

    expect(config.port).toBe(8080);
    expect(config.tz).toBe('Asia/Samarkand');
    expect(config.azureOpenAiApiVersion).toBe('2025-01-01-preview');
    expect(config.draftTtlMs).toBe(12 * 60 * 60 * 1000);
  });

  it('rejects empty or invalid ALLOWED_GROUP_IDS', () => {
    expect(() => parseEnv({ ...validEnv, ALLOWED_GROUP_IDS: '' })).toThrow(/ALLOWED_GROUP_IDS/);
    expect(() => parseEnv({ ...validEnv, ALLOWED_GROUP_IDS: 'abc,-100' })).toThrow(
      /ALLOWED_GROUP_IDS/,
    );
  });

  it('parses TELEGRAM_SALESPERSONS and rejects malformed entries', () => {
    expect(parseEnv(validEnv).salespersonByTelegramId.size).toBe(0);
    const config = parseEnv({
      ...validEnv,
      TELEGRAM_SALESPERSONS: '101:Sardor@mtprofi.uz, 102:malika@mtprofi.uz',
    });
    expect([...config.salespersonByTelegramId]).toEqual([
      [101, 'sardor@mtprofi.uz'],
      [102, 'malika@mtprofi.uz'],
    ]);
    expect(() => parseEnv({ ...validEnv, TELEGRAM_SALESPERSONS: 'sardor' })).toThrow(
      /TELEGRAM_SALESPERSONS/,
    );
  });

  it('rejects invalid URLs and never leaks secret values in error messages', () => {
    let caught: unknown;
    try {
      parseEnv({
        ...validEnv,
        ERP_API_BASE_URL: 'not-a-url',
        TELEGRAM_BOT_TOKEN: 'super-secret-bot-token',
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(Error);
    const message = (caught as Error).message;
    expect(message).toContain('ERP_API_BASE_URL');
    expect(message).not.toContain('super-secret-bot-token');
    expect(message).not.toContain('erp-secret-token');
    expect(message).not.toContain('azure-secret-key');
  });
});
