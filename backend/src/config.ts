/**
 * Centralized application configuration.
 *
 * OPEN/CLOSED DESIGN:
 * Want to add "Supplier C"? Add one object to the `SUPPLIERS` array below.
 * You do NOT need to edit workflows.ts, activities.ts, or compare.ts.
 *
 * TEMPORAL DETERMINISM NOTE:
 * This file intentionally avoids importing `dotenv`, `fs`, or reading `process.env`
 * at module load time so Temporal's workflow sandbox can safely import pure constants.
 * Server and worker entrypoints call `getRuntimeConfig()` after loading `.env`.
 */

import type {
  ResolvedSupplierConfig,
  RuntimeConfig,
  SupplierConfig,
  SupplierRetryPolicy,
} from './types';

/** Default currency assumed across all suppliers. */
export const DEFAULT_CURRENCY = 'INR' as const;

/** Default HTTP port for the Express API server. */
export const DEFAULT_API_PORT = 4000;

/** Default Temporal gRPC endpoint for local development. */
export const DEFAULT_TEMPORAL_ADDRESS = 'localhost:7233';

/** Default Temporal namespace. */
export const DEFAULT_TEMPORAL_NAMESPACE = 'default';

/** Shared task queue linking the API workflow starter and the Temporal worker. */
export const DEFAULT_TASK_QUEUE = 'hotel-rate-search';

/** Base URL where the built-in mock supplier routes are served. */
export const DEFAULT_SUPPLIER_BASE_URL = 'http://localhost:4000';

/** Allowed frontend origin during local development. */
export const DEFAULT_CORS_ORIGIN = 'http://localhost:5173';

/**
 * Per-attempt activity timeout (startToCloseTimeout).
 * Any supplier taking longer than 5 seconds is timed out and cancelled.
 */
export const DEFAULT_ACTIVITY_TIMEOUT = '5 seconds';

/**
 * Total timeout budget per supplier across all retry attempts (scheduleToCloseTimeout).
 *
 * Setting this to '5 seconds' prevents a hanging supplier from being retried 3 x 5s = 15s,
 * while fast 500 errors (with 200ms + 400ms backoff) still finish all 3 attempts in under 1s.
 */
export const DEFAULT_SCHEDULE_TO_CLOSE_TIMEOUT = '5 seconds';

/**
 * Activity heartbeat timeout sent to Temporal.
 *
 * Temporal SDK throttles outgoing heartbeats to `min(heartbeatTimeout * 0.8, 60s)`.
 * Without an explicit heartbeatTimeout, heartbeats are throttled to 60s and would
 * never reach Temporal Server during a 5s supplier call to deliver cancellations.
 * Setting '2 seconds' ensures heartbeats flush promptly (~1.6s) and cancellations
 * abort slow outbound HTTP requests cleanly well before they finish.
 */
export const DEFAULT_HEARTBEAT_TIMEOUT = '2 seconds';

/**
 * Interval used by activities to record heartbeats locally for Temporal to flush.
 */
export const ACTIVITY_HEARTBEAT_INTERVAL_MS = 500;

/**
 * Default retry policy for transient supplier errors (5xx responses and network failures).
 *
 * Backoff schedule:
 * - Attempt 1 fails -> wait 200ms
 * - Attempt 2 fails -> wait 400ms
 * - Attempt 3 runs  -> final try (maximumAttempts: 3)
 */
export const DEFAULT_RETRY_POLICY: SupplierRetryPolicy = {
  initialInterval: '200 ms',
  backoffCoefficient: 2,
  maximumInterval: '2 seconds',
  maximumAttempts: 3,
};

/**
 * Master list of hotel suppliers queried in parallel by the Temporal workflow.
 *
 * To add Supplier C in one step, append an entry like:
 * ```ts
 * {
 *   id: 'supplierC',
 *   name: 'Supplier C',
 *   path: '/supplierC/hotels',
 *   priority: 3,
 *   // url: 'https://api.supplierc.example.com/hotels', // Optional external URL
 * }
 * ```
 */
export const SUPPLIERS: SupplierConfig[] = [
  {
    id: 'supplierA',
    name: 'Supplier A',
    path: '/supplierA/hotels',
    priority: 1,
  },
  {
    id: 'supplierB',
    name: 'Supplier B',
    path: '/supplierB/hotels',
    priority: 2,
  },
];

/**
 * Resolves each supplier definition to a full HTTP URL using the given base URL.
 *
 * @param baseUrl - Base URL hosting local mock routes (e.g., "http://localhost:4000").
 * @param suppliers - Supplier definitions (defaults to the centralized SUPPLIERS list).
 * @returns Suppliers with fully resolved HTTP URLs.
 */
export function resolveSuppliers(
  baseUrl: string,
  suppliers: SupplierConfig[] = SUPPLIERS
): ResolvedSupplierConfig[] {
  const cleanBaseUrl = baseUrl.replace(/\/+$/, '');
  const resolved: ResolvedSupplierConfig[] = [];

  for (const supplier of suppliers) {
    const finalUrl = supplier.url ? supplier.url : `${cleanBaseUrl}${supplier.path}`;
    resolved.push({
      id: supplier.id,
      name: supplier.name,
      url: finalUrl,
      priority: supplier.priority,
    });
  }

  return resolved;
}

/**
 * Default resolved suppliers using localhost:4000.
 * Convenient for unit tests and local workflow defaults.
 */
export const DEFAULT_SUPPLIERS: ResolvedSupplierConfig[] = resolveSuppliers(
  DEFAULT_SUPPLIER_BASE_URL,
  SUPPLIERS
);

/**
 * Builds the runtime configuration from environment variables with safe defaults.
 * Call this from Node.js entrypoints (Express server and Temporal worker), never from workflows.
 *
 * @param env - Optional environment map (defaults to process.env).
 * @returns Fully resolved runtime configuration.
 */
export function getRuntimeConfig(env: NodeJS.ProcessEnv = process.env): RuntimeConfig {
  const parsedPort = Number(env.PORT);
  const port = Number.isInteger(parsedPort) && parsedPort > 0 ? parsedPort : DEFAULT_API_PORT;

  const supplierBaseUrl = env.SUPPLIER_BASE_URL?.trim() || `http://localhost:${port}`;
  const rawCorsOrigins = env.CORS_ORIGIN?.trim() || DEFAULT_CORS_ORIGIN;
  const corsOrigins = rawCorsOrigins
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);

  return {
    port,
    temporalAddress: env.TEMPORAL_ADDRESS?.trim() || DEFAULT_TEMPORAL_ADDRESS,
    temporalNamespace: env.TEMPORAL_NAMESPACE?.trim() || DEFAULT_TEMPORAL_NAMESPACE,
    taskQueue: env.TEMPORAL_TASK_QUEUE?.trim() || DEFAULT_TASK_QUEUE,
    supplierBaseUrl,
    corsOrigins,
    suppliers: resolveSuppliers(supplierBaseUrl, SUPPLIERS),
    activityTimeout: DEFAULT_ACTIVITY_TIMEOUT,
    scheduleToCloseTimeout: DEFAULT_SCHEDULE_TO_CLOSE_TIMEOUT,
    retryPolicy: DEFAULT_RETRY_POLICY,
  };
}
