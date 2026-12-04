export type Currency = 'USD' | 'EUR';
export const CURRENCIES: Currency[] = ['USD', 'EUR'];

export function formatMoney(minor: number, currency: Currency): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(minor / 100);
}

/**
 * Parses what a person types ("12", "12.5", "1,234.56") into minor units
 * without floating point math. Returns null for anything else.
 */
export function parseMajor(input: string): number | null {
  const s = input.trim().replace(/,/g, '');
  const m = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) return null;
  const minor = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  return minor > 0 ? minor : null;
}
