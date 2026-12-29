/**
 * Mock hotel supplier Express routes for local development and automated testing.
 *
 * Exposes:
 * - GET /supplierA/hotels
 * - GET /supplierB/hotels
 *
 * Simulation modes can be passed via query params (?mode=slow&delayMs=7000)
 * OR headers (x-mock-mode: slow, x-mock-delay-ms: 7000).
 *
 * Supported modes:
 * - normal         : Deterministic hotels (prices vary cleanly by city)
 * - slow           : Delays >5s (default 7000ms) to trigger Temporal's 5s timeout
 * - empty          : Returns []
 * - error          : Returns HTTP 500 server error
 * - flaky          : Fails HTTP 500 `failCount` times (default 2), then succeeds
 * - bad-request    : Returns HTTP 400 (demonstrates non-retryable 4xx handling)
 * - malformed      : Returns invalid JSON text (demonstrates safe non-retryable error)
 * - invalid-prices : Mixes negative/invalid hotel entries with one valid hotel
 * - random         : Realistic random latency, prices, and occasional transient 500s
 */

import { Router, type Request, type Response } from 'express';
import type { Hotel, MockSimulationMode } from '../types';

/** In-memory failure counter map used by the "flaky" simulation mode. */
const flakyFailureCounts = new Map<string, number>();

/** Default delay used when mode=slow (must exceed the 5s Temporal activity timeout). */
const DEFAULT_SLOW_DELAY_MS = 7000;

/** Default number of consecutive 500 errors before mode=flaky succeeds. */
const DEFAULT_FLAKY_FAIL_COUNT = 2;

/**
 * Reads a string parameter from either query string or an HTTP header.
 * Query parameters take precedence over headers for easy browser/curl testing.
 */
function readParam(req: Request, queryKey: string, headerKey: string): string | undefined {
  const queryValue = req.query[queryKey];
  if (typeof queryValue === 'string' && queryValue.trim().length > 0) {
    return queryValue.trim();
  }

  const headerValue = req.header(headerKey);
  if (typeof headerValue === 'string' && headerValue.trim().length > 0) {
    return headerValue.trim();
  }

  return undefined;
}

/**
 * Resolves the requested simulation mode, falling back to "normal".
 */
function readMode(req: Request): MockSimulationMode {
  const rawMode = (readParam(req, 'mode', 'x-mock-mode') ?? 'normal').toLowerCase();

  switch (rawMode) {
    case 'slow':
    case 'delay':
      return 'slow';
    case 'empty':
      return 'empty';
    case 'error':
    case '500':
      return 'error';
    case 'flaky':
      return 'flaky';
    case 'bad-request':
    case '400':
      return 'bad-request';
    case 'malformed':
      return 'malformed';
    case 'invalid-prices':
      return 'invalid-prices';
    case 'random':
      return 'random';
    default:
      return 'normal';
  }
}

/**
 * Parses a positive number from query/header input, or returns a fallback.
 */
function readNumber(
  req: Request,
  queryKey: string,
  headerKey: string,
  fallback: number
): number {
  const raw = readParam(req, queryKey, headerKey);
  if (!raw) {
    return fallback;
  }

  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return fallback;
  }
  return parsed;
}

/**
 * Waits for `ms` milliseconds while aborting cleanly if the client disconnects early.
 * Returns true if the delay finished normally, or false if the request closed first.
 */
function waitWithDisconnectCheck(req: Request, res: Response, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      cleanup();
      resolve(true);
    }, ms);

    const onClose = () => {
      if (!res.writableEnded) {
        clearTimeout(timer);
        cleanup();
        resolve(false);
      }
    };

    const cleanup = () => {
      res.removeListener('close', onClose);
    };

    res.on('close', onClose);
  });
}

/**
 * Returns deterministic sample hotels for a city so local demos are predictable.
 *
 * Handy city defaults (all prices in INR):
 * - "delhi" / "new delhi" -> Supplier A is cheaper
 * - "mumbai"              -> Supplier B is cheaper
 * - "goa"                 -> Exact price tie (Supplier A wins deterministically)
 * - any other city        -> Supplier A slightly cheaper by default
 */
function buildDeterministicHotels(
  supplierId: 'supplierA' | 'supplierB',
  rawCity: string,
  priceOverride?: number
): Hotel[] {
  const cityLabel = rawCity.trim() || 'Demo City';
  const cityKey = cityLabel.toLowerCase();

  let supplierAPrice = 4200;
  let supplierBPrice = 4650;

  if (cityKey === 'mumbai') {
    supplierAPrice = 5800;
    supplierBPrice = 5100;
  } else if (cityKey === 'goa') {
    supplierAPrice = 6500;
    supplierBPrice = 6500;
  } else if (cityKey === 'bengaluru' || cityKey === 'bangalore') {
    supplierAPrice = 3900;
    supplierBPrice = 4150;
  }

  if (supplierId === 'supplierA') {
    const primaryPrice = priceOverride ?? supplierAPrice;
    return [
      {
        hotelId: `a-${cityKey.replace(/\s+/g, '-')}-1`,
        name: `Grand ${cityLabel} Residency`,
        price: primaryPrice,
      },
      {
        hotelId: `a-${cityKey.replace(/\s+/g, '-')}-2`,
        name: `${cityLabel} Central Inn`,
        price: primaryPrice + 1200,
      },
    ];
  }

  const primaryPrice = priceOverride ?? supplierBPrice;
  return [
    {
      hotelId: `b-${cityKey.replace(/\s+/g, '-')}-1`,
      name: `Royal ${cityLabel} Suites`,
      price: primaryPrice,
    },
    {
      hotelId: `b-${cityKey.replace(/\s+/g, '-')}-2`,
      name: `${cityLabel} Horizon Stay`,
      price: primaryPrice + 950,
    },
  ];
}

/**
 * Resets in-memory flaky failure counters (handy between automated test runs).
 */
export function resetMockSupplierState(): void {
  flakyFailureCounts.clear();
}

/**
 * Creates a request handler for one mock hotel supplier.
 */
function createSupplierHandler(supplierId: 'supplierA' | 'supplierB', supplierName: string) {
  return async (req: Request, res: Response): Promise<void> => {
    const city = readParam(req, 'city', 'x-mock-city') ?? 'Delhi';
    const mode = readMode(req);
    const rawPrice = readParam(req, 'price', 'x-mock-price');
    const parsedPrice = rawPrice ? Number(rawPrice) : undefined;
    const priceOverride =
      parsedPrice !== undefined && Number.isFinite(parsedPrice) && parsedPrice > 0
        ? parsedPrice
        : undefined;

    if (mode === 'empty') {
      res.status(200).json([]);
      return;
    }

    if (mode === 'error') {
      res.status(500).json({ error: `${supplierName} encountered an internal server error.` });
      return;
    }

    if (mode === 'bad-request') {
      res.status(400).json({ error: `${supplierName} rejected invalid search parameters.` });
      return;
    }

    if (mode === 'malformed') {
      res.status(200).type('application/json').send('{invalid-json-payload');
      return;
    }

    if (mode === 'invalid-prices') {
      res.status(200).json([
        { hotelId: `${supplierId}-bad-neg`, name: 'Corrupt Negative Hotel', price: -100 },
        { hotelId: `${supplierId}-bad-str`, name: 'Corrupt String Price', price: 'not-a-number' },
        { hotelId: '', name: 'Missing ID Hotel', price: 1000 },
        ...buildDeterministicHotels(supplierId, city, priceOverride),
      ]);
      return;
    }

    if (mode === 'flaky') {
      const failCount = Math.floor(
        readNumber(req, 'failCount', 'x-mock-fail-count', DEFAULT_FLAKY_FAIL_COUNT)
      );
      const flakyKey =
        readParam(req, 'flakyKey', 'x-mock-flaky-key') ?? `${supplierId}:${city.toLowerCase()}`;
      const counterKey = `${supplierId}:${flakyKey}`;
      const seenFailures = flakyFailureCounts.get(counterKey) ?? 0;

      if (seenFailures < failCount) {
        flakyFailureCounts.set(counterKey, seenFailures + 1);
        res.status(500).json({
          error: `${supplierName} transient failure ${seenFailures + 1} of ${failCount}.`,
        });
        return;
      }

      // Reset once the request finally succeeds so repeated demos start fresh.
      flakyFailureCounts.delete(counterKey);
      res.status(200).json(buildDeterministicHotels(supplierId, city, priceOverride));
      return;
    }

    if (mode === 'slow') {
      const delayMs = readNumber(req, 'delayMs', 'x-mock-delay-ms', DEFAULT_SLOW_DELAY_MS);
      const finished = await waitWithDisconnectCheck(req, res, delayMs);
      if (!finished) {
        return;
      }
      res.status(200).json(buildDeterministicHotels(supplierId, city, priceOverride));
      return;
    }

    if (mode === 'random') {
      const randomDelay = 100 + Math.floor(Math.random() * 600);
      const finished = await waitWithDisconnectCheck(req, res, randomDelay);
      if (!finished) {
        return;
      }
      if (Math.random() < 0.2) {
        res.status(500).json({ error: `${supplierName} simulated random outage.` });
        return;
      }
      const jitter = Math.floor(Math.random() * 1500) - 500;
      const baseHotels = buildDeterministicHotels(supplierId, city, priceOverride).map((hotel) => ({
        ...hotel,
        price: Math.max(1000, hotel.price + jitter),
      }));
      res.status(200).json(baseHotels);
      return;
    }

    // Default "normal" mode: deterministic hotel list.
    res.status(200).json(buildDeterministicHotels(supplierId, city, priceOverride));
  };
}

/**
 * Express router mounting both mock hotel supplier endpoints.
 */
export function createMockSuppliersRouter(): Router {
  const router = Router();
  router.get('/supplierA/hotels', createSupplierHandler('supplierA', 'Supplier A'));
  router.get('/supplierB/hotels', createSupplierHandler('supplierB', 'Supplier B'));
  return router;
}
