export const CURRENCIES = ['USD', 'EUR'] as const;
export type Currency = (typeof CURRENCIES)[number];

const MINOR_UNITS: Record<Currency, number> = { USD: 2, EUR: 2 };

// Largest amount we accept in one request, in minor units (10 million).
// Keeps every sum we compute far below Number.MAX_SAFE_INTEGER.
export const MAX_AMOUNT = 1_000_000_000;

export function isCurrency(value: unknown): value is Currency {
  return typeof value === 'string' && (CURRENCIES as readonly string[]).includes(value);
}

/** True for a positive whole number of minor units within MAX_AMOUNT. */
export function isValidAmount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= MAX_AMOUNT;
}

/** Formats minor units for people, e.g. 123456 USD -> "$1,234.56". */
export function formatMoney(amount: number, currency: Currency): string {
  const digits = MINOR_UNITS[currency];
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(amount / 10 ** digits);
}
