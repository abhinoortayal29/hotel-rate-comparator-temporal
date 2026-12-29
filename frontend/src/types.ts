/**
 * Frontend TypeScript types mirroring the backend API contract.
 *
 * Kept intentionally small and separate from backend imports so the frontend
 * builds independently with Vite.
 */

/**
 * Available mock simulation modes exposed in the optional demo panel.
 */
export type MockSimulationMode =
  | 'normal'
  | 'slow'
  | 'empty'
  | 'error'
  | 'flaky'
  | 'bad-request'
  | 'malformed'
  | 'invalid-prices';

/**
 * Validated search payload sent to POST /api/search-hotels.
 */
export interface SearchFormValues {
  city: string;
  checkIn: string;
  checkOut: string;
  supplierAMode: MockSimulationMode;
  supplierBMode: MockSimulationMode;
}

/**
 * Winning hotel offer returned by the comparator.
 */
export interface HotelOffer {
  hotelId: string;
  name: string;
  price: number;
  supplierId: string;
  supplierName: string;
  priority: number;
}

/**
 * Per-supplier outcome summary returned alongside the winning offer.
 */
export interface SupplierResult {
  supplierId: string;
  supplierName: string;
  priority: number;
  status: 'success' | 'empty' | 'error';
  hotels: Array<{ hotelId: string; name: string; price: number }>;
  error?: string;
}

/**
 * Response shape returned by POST /api/search-hotels.
 */
export type SearchResponse =
  | {
      status: 'found';
      bestOffer: HotelOffer;
      suppliers: SupplierResult[];
      currency: 'INR';
    }
  | {
      status: 'no_hotels';
      message: string;
      suppliers: SupplierResult[];
      currency: 'INR';
    }
  | {
      status: 'error';
      error: string;
      suppliers: SupplierResult[];
      currency: 'INR';
    };
