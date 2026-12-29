/**
 * Pure input and payload validation helpers.
 *
 * Separating validation keeps Express routes, activities, and tests clean,
 * and guarantees consistent rules for city normalization, dates, and hotel payloads.
 */

import type { Hotel, SearchRequest, SupplierSimulationOptions } from '../types';

/** Strict YYYY-MM-DD date format check. */
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Result of validating an incoming search request body.
 */
export type ValidationResult =
  | { valid: true; value: SearchRequest }
  | { valid: false; error: string };

/**
 * Normalizes a city string by trimming surrounding whitespace and collapsing inner spaces.
 *
 * @param rawCity - Raw user input for the city field.
 * @returns Trimmed city string, or empty string if input is not a string.
 */
export function normalizeCity(rawCity: unknown): string {
  if (typeof rawCity !== 'string') {
    return '';
  }
  return rawCity.trim().replace(/\s+/g, ' ');
}

/**
 * Checks whether a string is a real calendar date in YYYY-MM-DD format.
 * Rejects impossible dates such as "2026-02-31".
 *
 * @param value - Value to check.
 * @returns True if valid YYYY-MM-DD date string.
 */
export function isValidIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !ISO_DATE_PATTERN.test(value)) {
    return false;
  }

  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime())) {
    return false;
  }

  return parsed.toISOString().slice(0, 10) === value;
}

/**
 * Validates and sanitizes optional simulation overrides sent with a search request.
 * Unknown or malformed entries are ignored cleanly instead of crashing.
 *
 * @param rawOverrides - Raw overrides map from the HTTP request body.
 * @returns Sanitized overrides map, or undefined if none were provided.
 */
function sanitizeSupplierOverrides(
  rawOverrides: unknown
): Record<string, SupplierSimulationOptions> | undefined {
  if (!rawOverrides || typeof rawOverrides !== 'object' || Array.isArray(rawOverrides)) {
    return undefined;
  }

  const allowedModes = new Set([
    'normal',
    'slow',
    'empty',
    'error',
    'flaky',
    'bad-request',
    'malformed',
    'invalid-prices',
    'random',
  ]);

  const cleaned: Record<string, SupplierSimulationOptions> = {};
  const entries = Object.entries(rawOverrides as Record<string, unknown>);

  for (const [supplierId, rawOption] of entries) {
    if (!rawOption || typeof rawOption !== 'object' || Array.isArray(rawOption)) {
      continue;
    }

    const option = rawOption as Record<string, unknown>;
    const sanitized: SupplierSimulationOptions = {};

    if (typeof option.mode === 'string' && allowedModes.has(option.mode)) {
      sanitized.mode = option.mode as SupplierSimulationOptions['mode'];
    }
    if (typeof option.delayMs === 'number' && Number.isFinite(option.delayMs) && option.delayMs >= 0) {
      sanitized.delayMs = Math.min(option.delayMs, 30000);
    }
    if (typeof option.price === 'number' && Number.isFinite(option.price) && option.price > 0) {
      sanitized.price = option.price;
    }
    if (
      typeof option.failCount === 'number' &&
      Number.isInteger(option.failCount) &&
      option.failCount >= 0
    ) {
      sanitized.failCount = option.failCount;
    }
    if (typeof option.flakyKey === 'string' && option.flakyKey.trim().length > 0) {
      sanitized.flakyKey = option.flakyKey.trim();
    }

    if (Object.keys(sanitized).length > 0) {
      cleaned[supplierId] = sanitized;
    }
  }

  return Object.keys(cleaned).length > 0 ? cleaned : undefined;
}

/**
 * Validates the JSON payload sent to POST /api/search-hotels.
 *
 * Checks:
 * - city is present after trimming
 * - checkIn and checkOut are valid YYYY-MM-DD dates
 * - checkOut is strictly after checkIn
 *
 * @param body - Untrusted request body from Express.
 * @returns Either a clean SearchRequest or a user-friendly error message.
 */
export function validateSearchRequest(body: unknown): ValidationResult {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { valid: false, error: 'Request body must be a JSON object.' };
  }

  const input = body as Record<string, unknown>;
  const city = normalizeCity(input.city);

  if (city.length === 0) {
    return { valid: false, error: 'City is required.' };
  }

  if (!isValidIsoDate(input.checkIn)) {
    return { valid: false, error: 'Check-in date must be a valid date (YYYY-MM-DD).' };
  }

  if (!isValidIsoDate(input.checkOut)) {
    return { valid: false, error: 'Check-out date must be a valid date (YYYY-MM-DD).' };
  }

  // ISO YYYY-MM-DD strings sort chronologically with simple string comparison.
  if (input.checkOut <= input.checkIn) {
    return { valid: false, error: 'Check-out date must be after the check-in date.' };
  }

  const supplierOverrides = sanitizeSupplierOverrides(input.supplierOverrides);

  return {
    valid: true,
    value: {
      city,
      checkIn: input.checkIn,
      checkOut: input.checkOut,
      ...(supplierOverrides ? { supplierOverrides } : {}),
    },
  };
}

/**
 * Checks whether a single raw item from a supplier looks like a valid Hotel.
 * Rejects missing IDs, empty names, non-numeric prices, NaN/Infinity, and prices <= 0.
 *
 * @param item - Untrusted element inside a supplier JSON array.
 * @returns True if item is safe to use in price comparisons.
 */
export function isValidHotel(item: unknown): item is Hotel {
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    return false;
  }

  const candidate = item as Record<string, unknown>;

  if (typeof candidate.hotelId !== 'string' || candidate.hotelId.trim().length === 0) {
    return false;
  }
  if (typeof candidate.name !== 'string' || candidate.name.trim().length === 0) {
    return false;
  }
  if (
    typeof candidate.price !== 'number' ||
    !Number.isFinite(candidate.price) ||
    candidate.price <= 0
  ) {
    return false;
  }

  return true;
}

/**
 * Filters a supplier's raw hotel list down to only valid hotels.
 * Invalid entries (such as negative prices or malformed objects) are dropped safely
 * so one bad record does not crash the whole search.
 *
 * @param rawHotels - Raw array returned by a supplier API.
 * @returns Cleaned list of valid Hotel objects.
 */
export function sanitizeHotels(rawHotels: unknown[]): Hotel[] {
  const validHotels: Hotel[] = [];

  for (const item of rawHotels) {
    if (isValidHotel(item)) {
      validHotels.push({
        hotelId: item.hotelId.trim(),
        name: item.name.trim(),
        price: item.price,
      });
    }
  }

  return validHotels;
}
