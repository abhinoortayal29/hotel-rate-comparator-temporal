/**
 * Shared TypeScript types for the Hotel Rate Comparator backend.
 *
 * Keeping all domain interfaces in one file gives new engineers a single
 * map of the data flowing from Express -> Temporal Workflow -> Activities -> Comparator.
 */

/**
 * A single hotel option returned by a supplier.
 */
export interface Hotel {
  /** Supplier-specific unique identifier for the hotel. */
  hotelId: string;
  /** Human-readable hotel name. */
  name: string;
  /** Total nightly/quoted price in INR. Must be a finite positive number. */
  price: number;
}

/**
 * A hotel offer enriched with which supplier provided it.
 * This is the object returned by the price comparator and displayed in the UI.
 */
export interface HotelOffer extends Hotel {
  /** Stable supplier identifier (e.g., "supplierA"). */
  supplierId: string;
  /** Human-readable supplier name (e.g., "Supplier A"). */
  supplierName: string;
  /** Tie-breaking priority (lower number wins when prices are equal). */
  priority: number;
}

/**
 * Static definition of a supplier stored in config.ts.
 * Adding a new supplier only requires adding one entry of this shape.
 */
export interface SupplierConfig {
  /** Stable unique identifier used in logs, overrides, and tie-breaking. */
  id: string;
  /** Friendly display name shown in API responses and the React UI. */
  name: string;
  /** Endpoint path appended to SUPPLIER_BASE_URL (e.g., "/supplierA/hotels"). */
  path: string;
  /** Tie-breaking order: lower numbers win (Supplier A = 1 beats Supplier B = 2). */
  priority: number;
  /** Optional full URL override for external suppliers hosted on another domain. */
  url?: string;
}

/**
 * Supplier definition after resolving its final HTTP URL for the current environment.
 */
export interface ResolvedSupplierConfig {
  /** Stable unique identifier. */
  id: string;
  /** Friendly display name. */
  name: string;
  /** Fully resolved HTTP endpoint URL. */
  url: string;
  /** Tie-breaking priority (lower number wins). */
  priority: number;
}

/**
 * Supported mock supplier simulation modes for testing and demos.
 */
export type MockSimulationMode =
  | 'normal'
  | 'slow'
  | 'empty'
  | 'error'
  | 'flaky'
  | 'bad-request'
  | 'malformed'
  | 'invalid-prices'
  | 'random';

/**
 * Optional simulation overrides forwarded as query parameters to mock suppliers.
 */
export interface SupplierSimulationOptions {
  /** Simulation mode to trigger on the mock endpoint. */
  mode?: MockSimulationMode;
  /** Delay in milliseconds when mode is "slow". */
  delayMs?: number;
  /** Explicit price override used to test cheaper/tie scenarios deterministically. */
  price?: number;
  /** Number of consecutive 500 errors before succeeding when mode is "flaky". */
  failCount?: number;
  /** Optional key isolating flaky failure counters across concurrent requests. */
  flakyKey?: string;
}

/**
 * Validated search request passed from the frontend to Express and into Temporal.
 */
export interface SearchRequest {
  /** Normalized (trimmed) city name. */
  city: string;
  /** Check-in date in YYYY-MM-DD format. */
  checkIn: string;
  /** Check-out date in YYYY-MM-DD format (must be strictly after checkIn). */
  checkOut: string;
  /** Optional per-supplier mock overrides for demoing edge cases from API or UI. */
  supplierOverrides?: Record<string, SupplierSimulationOptions>;
}

/**
 * Retry policy settings passed to Temporal activities.
 * Mirrors the subset of Temporal's RetryPolicy fields that we configure centrally.
 */
export interface SupplierRetryPolicy {
  /** Delay before the first retry (e.g., "200 ms"). */
  initialInterval: string;
  /** Multiplier applied to the delay after each failed attempt (e.g., 2). */
  backoffCoefficient: number;
  /** Maximum delay cap between retries (e.g., "2 seconds"). */
  maximumInterval: string;
  /** Total attempts including the initial try (e.g., 3 means 1 try + 2 retries). */
  maximumAttempts: number;
}

/**
 * Optional runtime configuration passed into the Temporal workflow.
 * Passing config via workflow input keeps workflows deterministic across replays
 * and lets tests inject custom suppliers without editing workflow code.
 */
export interface WorkflowSearchOptions {
  /** Suppliers to query in parallel. Defaults to DEFAULT_SUPPLIERS from config.ts. */
  suppliers?: ResolvedSupplierConfig[];
  /** Per-attempt timeout string accepted by Temporal (e.g., "5 seconds"). */
  activityTimeout?: string;
  /** Total timeout budget across retries for one supplier (e.g., "5 seconds"). */
  scheduleToCloseTimeout?: string;
  /** Retry policy for transient failures. Defaults to DEFAULT_RETRY_POLICY. */
  retryPolicy?: SupplierRetryPolicy;
}

/**
 * Normalized outcome for one supplier inside the workflow.
 */
export interface SupplierResult {
  /** Stable supplier identifier. */
  supplierId: string;
  /** Friendly supplier display name. */
  supplierName: string;
  /** Tie-breaking priority carried into the comparator. */
  priority: number;
  /** High-level outcome of calling this supplier. */
  status: 'success' | 'empty' | 'error';
  /** Valid hotels returned by this supplier (empty array when status is not "success"). */
  hotels: Hotel[];
  /** Safe, human-readable error message when status is "error". */
  error?: string;
}

/**
 * Structured response returned by both the Temporal workflow and POST /api/search-hotels.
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
      message: 'No hotels found';
      suppliers: SupplierResult[];
      currency: 'INR';
    }
  | {
      status: 'error';
      error: string;
      suppliers: SupplierResult[];
      currency: 'INR';
    };

/**
 * Runtime environment configuration used by the Express API server and Temporal worker.
 */
export interface RuntimeConfig {
  /** Express HTTP listen port. */
  port: number;
  /** Temporal gRPC server address (e.g., "localhost:7233"). */
  temporalAddress: string;
  /** Temporal namespace (e.g., "default"). */
  temporalNamespace: string;
  /** Shared Temporal task queue name. */
  taskQueue: string;
  /** Base URL where mock supplier endpoints are mounted. */
  supplierBaseUrl: string;
  /** Allowed CORS origins for the React frontend. */
  corsOrigins: string[];
  /** Suppliers with their final resolved HTTP URLs. */
  suppliers: ResolvedSupplierConfig[];
  /** Per-attempt activity timeout string. */
  activityTimeout: string;
  /** Total schedule-to-close timeout across retries per supplier. */
  scheduleToCloseTimeout: string;
  /** Retry policy applied to transient supplier errors. */
  retryPolicy: SupplierRetryPolicy;
}
