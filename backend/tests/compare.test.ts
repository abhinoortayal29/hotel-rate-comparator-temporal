/**
 * Unit tests for pure price-comparison, tie-breaking, and input validation logic.
 */

import type { SupplierResult } from '../src/types';
import { pickCheapestHotel } from '../src/utils/compare';
import {
  isValidIsoDate,
  normalizeCity,
  sanitizeHotels,
  validateSearchRequest,
} from '../src/utils/validation';

describe('pickCheapestHotel (comparator unit tests)', () => {
  test('Scenario 1: Supplier A cheaper -> returns A result', () => {
    const results: SupplierResult[] = [
      {
        supplierId: 'supplierA',
        supplierName: 'Supplier A',
        priority: 1,
        status: 'success',
        hotels: [{ hotelId: 'a1', name: 'Hotel Alpha', price: 3500 }],
      },
      {
        supplierId: 'supplierB',
        supplierName: 'Supplier B',
        priority: 2,
        status: 'success',
        hotels: [{ hotelId: 'b1', name: 'Hotel Beta', price: 4200 }],
      },
    ];

    expect(pickCheapestHotel(results)).toEqual({
      hotelId: 'a1',
      name: 'Hotel Alpha',
      price: 3500,
      supplierId: 'supplierA',
      supplierName: 'Supplier A',
      priority: 1,
    });
  });

  test('Scenario 2: Supplier B cheaper -> returns B result', () => {
    const results: SupplierResult[] = [
      {
        supplierId: 'supplierA',
        supplierName: 'Supplier A',
        priority: 1,
        status: 'success',
        hotels: [{ hotelId: 'a1', name: 'Hotel Alpha', price: 5000 }],
      },
      {
        supplierId: 'supplierB',
        supplierName: 'Supplier B',
        priority: 2,
        status: 'success',
        hotels: [{ hotelId: 'b1', name: 'Hotel Beta', price: 4100 }],
      },
    ];

    expect(pickCheapestHotel(results)).toEqual({
      hotelId: 'b1',
      name: 'Hotel Beta',
      price: 4100,
      supplierId: 'supplierB',
      supplierName: 'Supplier B',
      priority: 2,
    });
  });

  test('Scenario 3: Both return same rate (Tie) -> Supplier A wins deterministically even if B arrives first', () => {
    const results: SupplierResult[] = [
      {
        supplierId: 'supplierB',
        supplierName: 'Supplier B',
        priority: 2,
        status: 'success',
        hotels: [{ hotelId: 'b1', name: 'Hotel Beta', price: 4500 }],
      },
      {
        supplierId: 'supplierA',
        supplierName: 'Supplier A',
        priority: 1,
        status: 'success',
        hotels: [{ hotelId: 'a1', name: 'Hotel Alpha', price: 4500 }],
      },
    ];

    const winner = pickCheapestHotel(results);
    expect(winner?.supplierId).toBe('supplierA');
    expect(winner?.hotelId).toBe('a1');
    expect(winner?.price).toBe(4500);
  });

  test('Scenario 4: Supplier A fails, B succeeds -> returns B result', () => {
    const results: SupplierResult[] = [
      {
        supplierId: 'supplierA',
        supplierName: 'Supplier A',
        priority: 1,
        status: 'error',
        hotels: [],
        error: 'HTTP 500',
      },
      {
        supplierId: 'supplierB',
        supplierName: 'Supplier B',
        priority: 2,
        status: 'success',
        hotels: [{ hotelId: 'b1', name: 'Hotel Beta', price: 4800 }],
      },
    ];

    expect(pickCheapestHotel(results)?.supplierId).toBe('supplierB');
  });

  test('Scenario 5: Both fail -> returns null', () => {
    const results: SupplierResult[] = [
      {
        supplierId: 'supplierA',
        supplierName: 'Supplier A',
        priority: 1,
        status: 'error',
        hotels: [],
        error: 'Timeout',
      },
      {
        supplierId: 'supplierB',
        supplierName: 'Supplier B',
        priority: 2,
        status: 'error',
        hotels: [],
        error: 'HTTP 500',
      },
    ];

    expect(pickCheapestHotel(results)).toBeNull();
  });

  test('Scenario 6: One returns empty [] -> uses the available result', () => {
    const results: SupplierResult[] = [
      {
        supplierId: 'supplierA',
        supplierName: 'Supplier A',
        priority: 1,
        status: 'empty',
        hotels: [],
      },
      {
        supplierId: 'supplierB',
        supplierName: 'Supplier B',
        priority: 2,
        status: 'success',
        hotels: [{ hotelId: 'b2', name: 'Coastal Inn', price: 3200 }],
      },
    ];

    expect(pickCheapestHotel(results)?.hotelId).toBe('b2');
  });

  test('Scenario 7: Both return empty [] -> returns null', () => {
    const results: SupplierResult[] = [
      {
        supplierId: 'supplierA',
        supplierName: 'Supplier A',
        priority: 1,
        status: 'empty',
        hotels: [],
      },
      {
        supplierId: 'supplierB',
        supplierName: 'Supplier B',
        priority: 2,
        status: 'empty',
        hotels: [],
      },
    ];

    expect(pickCheapestHotel(results)).toBeNull();
  });

  test('Extra: ignores negative, zero, NaN, Infinity, and malformed hotel entries safely', () => {
    const results: SupplierResult[] = [
      {
        supplierId: 'supplierA',
        supplierName: 'Supplier A',
        priority: 1,
        status: 'success',
        hotels: [
          { hotelId: 'bad-neg', name: 'Negative', price: -500 },
          { hotelId: 'bad-zero', name: 'Zero', price: 0 },
          { hotelId: 'bad-nan', name: 'NaN', price: Number.NaN },
          { hotelId: 'bad-inf', name: 'Infinity', price: Number.POSITIVE_INFINITY },
          { hotelId: '', name: 'Missing ID', price: 100 },
          { hotelId: 'good-a', name: 'Valid A', price: 4000 },
        ],
      },
    ];

    expect(pickCheapestHotel(results)?.hotelId).toBe('good-a');
  });
});

describe('validation helpers', () => {
  test('normalizeCity trims whitespace and collapses internal spaces', () => {
    expect(normalizeCity('  New   Delhi  ')).toBe('New Delhi');
    expect(normalizeCity(123)).toBe('');
  });

  test('isValidIsoDate rejects impossible calendar dates', () => {
    expect(isValidIsoDate('2026-12-29')).toBe(true);
    expect(isValidIsoDate('2026-02-31')).toBe(false);
    expect(isValidIsoDate('29-12-2026')).toBe(false);
  });

  test('validateSearchRequest rejects missing city and invalid date ranges', () => {
    expect(
      validateSearchRequest({ city: '   ', checkIn: '2026-12-29', checkOut: '2026-12-31' }).valid
    ).toBe(false);

    expect(
      validateSearchRequest({ city: 'Delhi', checkIn: '2026-12-31', checkOut: '2026-12-31' }).valid
    ).toBe(false);

    expect(
      validateSearchRequest({ city: 'Delhi', checkIn: '2026-12-31', checkOut: '2026-12-29' }).valid
    ).toBe(false);
  });

  test('validateSearchRequest trims city and accepts valid date range', () => {
    const result = validateSearchRequest({
      city: '  mumbai  ',
      checkIn: '2026-12-29',
      checkOut: '2026-12-31',
    });

    expect(result).toEqual({
      valid: true,
      value: {
        city: 'mumbai',
        checkIn: '2026-12-29',
        checkOut: '2026-12-31',
      },
    });
  });

  test('sanitizeHotels drops malformed entries without throwing', () => {
    const cleaned = sanitizeHotels([
      null,
      'string-item',
      { hotelId: 'h1', name: 'Bad Price', price: '100' },
      { hotelId: 'h2', name: 'Negative', price: -1 },
      { hotelId: 'h3', name: 'Valid Stay', price: 2999 },
    ]);

    expect(cleaned).toEqual([{ hotelId: 'h3', name: 'Valid Stay', price: 2999 }]);
  });
});
