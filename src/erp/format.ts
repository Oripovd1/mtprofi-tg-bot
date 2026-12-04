const RELEASE_KEY_PATTERN = /^[A-Za-z0-9:_-]{1,64}$/;

/**
 * Formats a finite non-negative number into an ERP decimal string with 2 decimal places.
 */
export function formatErpDecimal(value: number): string {
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`Invalid ERP decimal value: ${value}`);
  }
  const rounded = Math.round((value + Number.EPSILON) * 100) / 100;
  return rounded.toFixed(2);
}

/**
 * Builds an ERP-compliant releaseKey from Telegram chat and message IDs.
 */
export function formatReleaseKey(chatId: number, messageId: number): string {
  const key = `${chatId}:${messageId}`;
  if (!RELEASE_KEY_PATTERN.test(key)) {
    throw new Error(`Invalid releaseKey generated: ${key}`);
  }
  return key;
}

/**
 * Formats a Date as YYYY-MM-DD in the specified IANA timezone (default Asia/Tashkent).
 */
export function getSaleDateInTimezone(tz: string, now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);

  const year = parts.find((p) => p.type === 'year')?.value;
  const month = parts.find((p) => p.type === 'month')?.value;
  const day = parts.find((p) => p.type === 'day')?.value;

  if (!year || !month || !day) {
    throw new Error(`Failed to format date in timezone: ${tz}`);
  }

  return `${year}-${month}-${day}`;
}
