import { CURRENCIES, MAX_AMOUNT, isCurrency, isValidAmount, type Currency } from '../money.js';
import { badRequest } from './errors.js';

// Small hand written validators. The API surface is small enough that a
// schema library would add more weight than it removes.

export type Json = Record<string, unknown>;

export function asObject(body: unknown): Json {
  if (body === undefined || body === null) return {};
  if (typeof body !== 'object' || Array.isArray(body)) throw badRequest('Request body must be a JSON object');
  return body as Json;
}

export function currency(body: Json, field = 'currency'): Currency {
  const v = body[field];
  if (!isCurrency(v)) throw badRequest(`${field} must be one of ${CURRENCIES.join(', ')}`, { field });
  return v;
}

export function amount(body: Json, field = 'amount'): number {
  const v = body[field];
  if (!isValidAmount(v)) {
    throw badRequest(`${field} must be a positive integer in minor units (max ${MAX_AMOUNT})`, { field });
  }
  return v;
}

export function optionalAmount(body: Json, field = 'amount'): number | undefined {
  return body[field] === undefined || body[field] === null ? undefined : amount(body, field);
}

export function string(body: Json, field: string, opts: { max?: number; min?: number } = {}): string {
  const v = body[field];
  const max = opts.max ?? 200;
  const min = opts.min ?? 1;
  if (typeof v !== 'string' || v.trim().length < min || v.length > max) {
    throw badRequest(`${field} must be a string of ${min} to ${max} characters`, { field });
  }
  return v.trim();
}

export function optionalString(body: Json, field: string, opts: { max?: number } = {}): string | undefined {
  const v = body[field];
  if (v === undefined || v === null || v === '') return undefined;
  return string(body, field, opts);
}

export function optionalInt(body: Json, field: string, min: number, max: number): number | undefined {
  const v = body[field];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < min || v > max) {
    throw badRequest(`${field} must be an integer between ${min} and ${max}`, { field });
  }
  return v;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

export function queryLimit(raw: string | null, fallback = 50, max = 200): number {
  if (raw === null) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > max) throw badRequest(`limit must be an integer between 1 and ${max}`);
  return n;
}
