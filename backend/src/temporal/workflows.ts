/**
 * Temporal workflow orchestrating parallel hotel rate searches.
 *
 * DETERMINISM RULES:
 * Workflows are replayed from event history after restarts or crashes.
 * Therefore this file must NEVER call fetch(), read process.env, read the clock directly,
 * or generate random numbers. All side effects happen inside activities.
 *
 * OPEN/CLOSED DESIGN:
 * The workflow loops over whatever supplier list is supplied via config (defaulting to
 * DEFAULT_SUPPLIERS from config.ts). Adding Supplier C requires zero edits to this file.
 */

import {
  ActivityCancellationType,
  ActivityFailure,
  CancellationScope,
  CancelledFailure,
  isCancellation,
  proxyActivities,
  TimeoutFailure,
} from '@temporalio/workflow';
import type { Duration } from '@temporalio/common';
import {
  DEFAULT_ACTIVITY_TIMEOUT,
  DEFAULT_CURRENCY,
  DEFAULT_HEARTBEAT_TIMEOUT,
  DEFAULT_RETRY_POLICY,
  DEFAULT_SCHEDULE_TO_CLOSE_TIMEOUT,
  DEFAULT_SUPPLIERS,
} from '../config';
import type {
  Hotel,
  ResolvedSupplierConfig,
  SearchRequest,
  SearchResponse,
  SupplierResult,
  WorkflowSearchOptions,
} from '../types';
import { pickCheapestHotel } from '../utils/compare';
import type * as activities from './activities';

/**
 * Checks whether any settled promise failed specifically because of cancellation.
 *
 * `Promise.allSettled` captures rejections instead of throwing them, so we check
 * explicitly to avoid reporting a user cancellation as "All suppliers failed".
 */
function hasCancellationFailure(results: PromiseSettledResult<SupplierResult>[]): boolean {
  for (const result of results) {
    if (result.status === 'rejected' && isCancellation(result.reason)) {
      return true;
    }
  }
  return false;
}

/**
 * Extracts a clean, user-friendly error description from a failed Temporal activity.
 */
function formatSupplierError(supplierName: string, reason: unknown): string {
  if (reason instanceof ActivityFailure) {
    if (reason.cause instanceof TimeoutFailure) {
      return `${supplierName} timed out.`;
    }
    if (reason.cause && reason.cause.message) {
      return reason.cause.message;
    }
  }

  if (reason instanceof Error && reason.message) {
    return reason.message;
  }

  return `${supplierName} failed unexpectedly.`;
}

/**
 * Calls one supplier activity and wraps its outcome into a uniform SupplierResult.
 * If the workflow itself was cancelled, the cancellation error is re-thrown so the
 * workflow can stop cleanly.
 */
async function querySingleSupplier(
  supplier: ResolvedSupplierConfig,
  request: SearchRequest,
  fetchHotels: typeof activities.fetchSupplierHotels
): Promise<SupplierResult> {
  try {
    const hotels: Hotel[] = await fetchHotels(supplier, request);

    if (hotels.length === 0) {
      return {
        supplierId: supplier.id,
        supplierName: supplier.name,
        priority: supplier.priority,
        status: 'empty',
        hotels: [],
      };
    }

    return {
      supplierId: supplier.id,
      supplierName: supplier.name,
      priority: supplier.priority,
      status: 'success',
      hotels,
    };
  } catch (error) {
    if (isCancellation(error)) {
      throw error;
    }

    return {
      supplierId: supplier.id,
      supplierName: supplier.name,
      priority: supplier.priority,
      status: 'error',
      hotels: [],
      error: formatSupplierError(supplier.name, error),
    };
  }
}

/**
 * Main Temporal workflow for comparing hotel rates across all configured suppliers.
 *
 * Execution flow:
 * 1. Configure activity proxy with 5s timeout and retry policy (maximumAttempts: 3).
 * 2. Launch every supplier activity in parallel with `Promise.allSettled`.
 * 3. Abort cleanly with `CancelledFailure` if the user cancels the search.
 * 4. Pick the cheapest valid hotel deterministically via `pickCheapestHotel()`.
 * 5. Return one of: `found`, `no_hotels` ("No hotels found"), or `error` (all failed).
 *
 * @param request - Validated city, checkIn, checkOut, and optional mock overrides.
 * @param options - Optional suppliers, timeouts, and retry overrides.
 * @returns Structured SearchResponse describing the winning offer or failure.
 */
export async function searchHotelsWorkflow(
  request: SearchRequest,
  options: WorkflowSearchOptions = {}
): Promise<SearchResponse> {
  const suppliers = options.suppliers ?? DEFAULT_SUPPLIERS;
  const activityTimeout = (options.activityTimeout ?? DEFAULT_ACTIVITY_TIMEOUT) as Duration;
  const scheduleToCloseTimeout = (options.scheduleToCloseTimeout ??
    DEFAULT_SCHEDULE_TO_CLOSE_TIMEOUT) as Duration;
  const retryPolicy = options.retryPolicy ?? DEFAULT_RETRY_POLICY;

  // TRY_CANCEL sends cancellation to in-flight activities immediately when the workflow is
  // cancelled without blocking the workflow exit on a slow, unresponsive external server.
  //
  // Both startToCloseTimeout and scheduleToCloseTimeout default to '5 seconds':
  // - Fast 500 errors retry up to 3 times (200ms + 400ms backoff ~= 0.7s total).
  // - A slow supplier hanging >5s times out at 5s instead of retrying for 3 x 5s = 15s.
  const { fetchSupplierHotels } = proxyActivities<typeof activities>({
    startToCloseTimeout: activityTimeout,
    scheduleToCloseTimeout,
    heartbeatTimeout: DEFAULT_HEARTBEAT_TIMEOUT as Duration,
    cancellationType: ActivityCancellationType.TRY_CANCEL,
    retry: {
      initialInterval: retryPolicy.initialInterval as Duration,
      backoffCoefficient: retryPolicy.backoffCoefficient,
      maximumInterval: retryPolicy.maximumInterval as Duration,
      maximumAttempts: retryPolicy.maximumAttempts,
    },
  });

  // Run all configured suppliers in parallel. `Promise.allSettled` ensures one failing
  // or slow supplier never prevents the other suppliers from returning a result.
  const tasks: Array<Promise<SupplierResult>> = [];
  for (const supplier of suppliers) {
    tasks.push(querySingleSupplier(supplier, request, fetchSupplierHotels));
  }

  const settled = await Promise.allSettled(tasks);

  // Stop gracefully if the user cancelled mid-search (e.g., Cancel button or closed browser tab).
  if (CancellationScope.current().consideredCancelled || hasCancellationFailure(settled)) {
    throw new CancelledFailure('Hotel rate search was cancelled.');
  }

  const supplierResults: SupplierResult[] = [];
  for (const item of settled) {
    if (item.status === 'fulfilled') {
      supplierResults.push(item.value);
    }
  }

  const bestOffer = pickCheapestHotel(supplierResults);

  if (bestOffer !== null) {
    return {
      status: 'found',
      bestOffer,
      suppliers: supplierResults,
      currency: DEFAULT_CURRENCY,
    };
  }

  // Distinguish "all suppliers errored" from "suppliers responded, but no rooms matched".
  const hasAnyError = supplierResults.some((result) => result.status === 'error');
  const hasAnyEmpty = supplierResults.some((result) => result.status === 'empty');

  if (supplierResults.length > 0 && hasAnyError && !hasAnyEmpty) {
    return {
      status: 'error',
      error: 'All hotel suppliers failed to respond. Please try again.',
      suppliers: supplierResults,
      currency: DEFAULT_CURRENCY,
    };
  }

  return {
    status: 'no_hotels',
    message: 'No hotels found',
    suppliers: supplierResults,
    currency: DEFAULT_CURRENCY,
  };
}
