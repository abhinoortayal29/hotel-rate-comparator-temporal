/**
 * Pure price-comparison and tie-breaking logic.
 *
 * WHY THIS FILE EXISTS:
 * Business rules for picking the "winning" hotel change frequently.
 * Keeping them here as pure functions with zero Temporal or Express imports
 * lets engineers update comparison rules in ~3 lines and test them instantly.
 */

import type { HotelOffer, SupplierResult } from '../types';
import { isValidHotel } from './validation';

/**
 * Decides whether a candidate offer should replace the current best offer.
 *
 * CHANGE BUSINESS RULES HERE:
 * 1. Lower price wins.
 * 2. On an exact price tie, lower supplier priority wins (Supplier A = 1 beats Supplier B = 2).
 * 3. Final fallback compares supplierId then hotelId so results are always deterministic
 *    regardless of which supplier responded first over the network.
 *
 * @param candidate - New valid hotel offer being evaluated.
 * @param currentBest - Best valid offer found so far.
 * @returns True if candidate beats currentBest.
 */
export function isBetterOffer(candidate: HotelOffer, currentBest: HotelOffer): boolean {
  if (candidate.price !== currentBest.price) {
    return candidate.price < currentBest.price;
  }
  if (candidate.priority !== currentBest.priority) {
    return candidate.priority < currentBest.priority;
  }
  if (candidate.supplierId !== currentBest.supplierId) {
    return candidate.supplierId.localeCompare(currentBest.supplierId) < 0;
  }
  return candidate.hotelId.localeCompare(currentBest.hotelId) < 0;
}

/**
 * Selects the single cheapest valid hotel offer across all supplier results.
 *
 * Suppliers that failed, returned empty arrays, or returned invalid/negative prices
 * are skipped safely without throwing.
 *
 * @param results - Outcomes collected from all suppliers.
 * @returns The winning HotelOffer, or null if no valid hotels were found.
 */
export function pickCheapestHotel(results: SupplierResult[]): HotelOffer | null {
  let bestOffer: HotelOffer | null = null;

  for (const result of results) {
    if (result.status !== 'success') {
      continue;
    }

    for (const hotel of result.hotels) {
      // Defensive check in case a caller passes unsanitized supplier results directly.
      if (!isValidHotel(hotel)) {
        continue;
      }

      const candidate: HotelOffer = {
        hotelId: hotel.hotelId.trim(),
        name: hotel.name.trim(),
        price: hotel.price,
        supplierId: result.supplierId,
        supplierName: result.supplierName,
        priority: result.priority,
      };

      if (bestOffer === null || isBetterOffer(candidate, bestOffer)) {
        bestOffer = candidate;
      }
    }
  }

  return bestOffer;
}
