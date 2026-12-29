/**
 * Temporal activities for calling external hotel suppliers over HTTP.
 *
 * WHY THIS IS AN ACTIVITY (NOT IN WORKFLOWS):
 * Temporal workflows must be deterministic so they can replay safely after crashes.
 * HTTP requests, network errors, and AbortControllers have non-deterministic side effects,
 * so they live exclusively in activities.
 */

import { Context } from '@temporalio/activity';
import { ApplicationFailure, CancelledFailure } from '@temporalio/common';
import { ACTIVITY_HEARTBEAT_INTERVAL_MS } from '../config';
import type { Hotel, ResolvedSupplierConfig, SearchRequest } from '../types';
import { sanitizeHotels } from '../utils/validation';

/**
 * Builds the final HTTP request URL for a supplier, including query parameters
 * for the search dates and any optional mock simulation overrides.
 *
 * @param supplier - Resolved supplier config containing base endpoint URL.
 * @param request - Validated hotel search request.
 * @returns Full URL string ready for fetch().
 */
export function buildSupplierUrl(supplier: ResolvedSupplierConfig, request: SearchRequest): string {
  const url = new URL(supplier.url);
  url.searchParams.set('city', request.city);
  url.searchParams.set('checkIn', request.checkIn);
  url.searchParams.set('checkOut', request.checkOut);

  const override = request.supplierOverrides?.[supplier.id];
  if (override) {
    if (override.mode) {
      url.searchParams.set('mode', override.mode);
    }
    if (override.delayMs !== undefined) {
      url.searchParams.set('delayMs', String(override.delayMs));
    }
    if (override.price !== undefined) {
      url.searchParams.set('price', String(override.price));
    }
    if (override.failCount !== undefined) {
      url.searchParams.set('failCount', String(override.failCount));
    }
    if (override.flakyKey) {
      url.searchParams.set('flakyKey', override.flakyKey);
    }
  }

  return url.toString();
}

/**
 * Fetches available hotel rates from a single supplier.
 *
 * Error classification (smart retries):
 * - HTTP 5xx and transient network failures -> retryable ApplicationFailure
 *   (Temporal retries up to `maximumAttempts: 3` with exponential backoff).
 * - HTTP 4xx and malformed/non-array JSON -> non-retryable ApplicationFailure
 *   (Temporal stops retrying this supplier immediately to avoid wasted calls).
 * - Invalid/negative individual hotel entries -> filtered out safely without crashing.
 * - Cancellation via Temporal cancellationSignal -> aborts HTTP request and throws CancelledFailure.
 *
 * @param supplier - Supplier definition with its resolved HTTP URL.
 * @param request - Validated search parameters.
 * @returns Cleaned array of valid hotels (may be empty if the supplier has no rooms).
 */
export async function fetchSupplierHotels(
  supplier: ResolvedSupplierConfig,
  request: SearchRequest
): Promise<Hotel[]> {
  const context = Context.current();
  const { cancellationSignal } = context;

  if (cancellationSignal.aborted) {
    throw new CancelledFailure(`${supplier.name} request cancelled before starting.`);
  }

  const targetUrl = buildSupplierUrl(supplier, request);
  const fetchController = new AbortController();

  // Bridge Temporal's cancellation signal into fetch()'s AbortController so a timeout
  // or user cancel immediately closes the outbound HTTP request instead of leaking it.
  const onCancel = () => {
    fetchController.abort(cancellationSignal.reason);
  };
  cancellationSignal.addEventListener('abort', onCancel, { once: true });

  // Temporal delivers server-side cancellations to running activities during heartbeats.
  // Sending periodic heartbeats ensures a slow >5s supplier learns about user cancellation promptly.
  const heartbeatTimer = setInterval(() => {
    if (!cancellationSignal.aborted) {
      context.heartbeat(`Waiting for ${supplier.name}`);
    }
  }, ACTIVITY_HEARTBEAT_INTERVAL_MS);

  try {
    let response: Response;

    try {
      response = await fetch(targetUrl, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
        },
        signal: fetchController.signal,
      });
    } catch (networkError) {
      if (cancellationSignal.aborted) {
        throw new CancelledFailure(`${supplier.name} request was cancelled.`);
      }

      const message =
        networkError instanceof Error ? networkError.message : 'Unknown network error';
      throw ApplicationFailure.retryable(
        `${supplier.name} network failure: ${message}`,
        'SupplierNetworkError'
      );
    }

    // 4xx errors are client/config issues, so retrying the exact same request will not help.
    if (response.status >= 400 && response.status < 500) {
      throw ApplicationFailure.nonRetryable(
        `${supplier.name} rejected the request with HTTP ${response.status}.`,
        'SupplierClientError'
      );
    }

    // 5xx errors are usually transient server problems, so allow Temporal to retry them.
    if (response.status >= 500) {
      throw ApplicationFailure.retryable(
        `${supplier.name} returned HTTP ${response.status}.`,
        'SupplierServerError'
      );
    }

    if (!response.ok) {
      throw ApplicationFailure.nonRetryable(
        `${supplier.name} returned unexpected HTTP ${response.status}.`,
        'SupplierUnexpectedStatus'
      );
    }

    // Read body as text first so malformed JSON yields a clear non-retryable error.
    let rawBody: string;
    try {
      rawBody = await response.text();
    } catch (readError) {
      if (cancellationSignal.aborted) {
        throw new CancelledFailure(`${supplier.name} response read was cancelled.`);
      }
      const message = readError instanceof Error ? readError.message : 'Failed to read body';
      throw ApplicationFailure.retryable(
        `${supplier.name} failed while reading response: ${message}`,
        'SupplierReadError'
      );
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      throw ApplicationFailure.nonRetryable(
        `${supplier.name} returned malformed JSON.`,
        'SupplierMalformedJson'
      );
    }

    if (!Array.isArray(parsed)) {
      throw ApplicationFailure.nonRetryable(
        `${supplier.name} returned an unexpected JSON shape (expected an array).`,
        'SupplierInvalidPayload'
      );
    }

    // Filter out individual bad records (e.g., negative prices) without failing valid hotels.
    return sanitizeHotels(parsed);
  } finally {
    clearInterval(heartbeatTimer);
    cancellationSignal.removeEventListener('abort', onCancel);
  }
}
