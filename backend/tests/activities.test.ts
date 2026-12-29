/**
 * Activity tests for `fetchSupplierHotels` using Temporal's MockActivityEnvironment
 * and a real in-process Express mock supplier server on an ephemeral port.
 */

import type { Server } from 'http';
import type { AddressInfo } from 'net';
import { ApplicationFailure, CancelledFailure } from '@temporalio/common';
import { MockActivityEnvironment } from '@temporalio/testing';
import { createApp } from '../src/api/server';
import { resetMockSupplierState } from '../src/mock/suppliers';
import { fetchSupplierHotels } from '../src/temporal/activities';
import type { ResolvedSupplierConfig, SearchRequest } from '../src/types';

describe('fetchSupplierHotels activity', () => {
  let server: Server;
  let baseUrl: string;

  const baseRequest: SearchRequest = {
    city: 'Delhi',
    checkIn: '2026-12-29',
    checkOut: '2026-12-31',
  };

  beforeAll(async () => {
    const app = createApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => resolve());
    });
    const address = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  beforeEach(() => {
    resetMockSupplierState();
  });

  function makeSupplier(id: 'supplierA' | 'supplierB'): ResolvedSupplierConfig {
    return {
      id,
      name: id === 'supplierA' ? 'Supplier A' : 'Supplier B',
      url: `${baseUrl}/${id}/hotels`,
      priority: id === 'supplierA' ? 1 : 2,
    };
  }

  test('returns parsed hotels on HTTP 200', async () => {
    const env = new MockActivityEnvironment();
    const hotels = await env.run(fetchSupplierHotels, makeSupplier('supplierA'), baseRequest);

    expect(hotels.length).toBeGreaterThan(0);
    expect(hotels[0].price).toBeGreaterThan(0);
  });

  test('filters out negative and invalid hotel prices without crashing', async () => {
    const env = new MockActivityEnvironment();
    const hotels = await env.run(fetchSupplierHotels, makeSupplier('supplierA'), {
      ...baseRequest,
      supplierOverrides: { supplierA: { mode: 'invalid-prices' } },
    });

    expect(hotels.length).toBeGreaterThan(0);
    expect(hotels.every((hotel) => hotel.price > 0 && hotel.hotelId.length > 0)).toBe(true);
  });

  test('throws retryable ApplicationFailure on HTTP 500', async () => {
    const env = new MockActivityEnvironment();

    await expect(
      env.run(fetchSupplierHotels, makeSupplier('supplierA'), {
        ...baseRequest,
        supplierOverrides: { supplierA: { mode: 'error' } },
      })
    ).rejects.toMatchObject({
      nonRetryable: false,
      type: 'SupplierServerError',
    });
  });

  test('throws non-retryable ApplicationFailure on HTTP 400', async () => {
    const env = new MockActivityEnvironment();

    let caughtError: unknown;
    try {
      await env.run(fetchSupplierHotels, makeSupplier('supplierA'), {
        ...baseRequest,
        supplierOverrides: { supplierA: { mode: 'bad-request' } },
      });
    } catch (error) {
      caughtError = error;
    }

    expect(caughtError).toBeInstanceOf(ApplicationFailure);
    expect((caughtError as ApplicationFailure).nonRetryable).toBe(true);
  });

  test('throws non-retryable ApplicationFailure on malformed JSON', async () => {
    const env = new MockActivityEnvironment();

    let caughtError: unknown;
    try {
      await env.run(fetchSupplierHotels, makeSupplier('supplierA'), {
        ...baseRequest,
        supplierOverrides: { supplierA: { mode: 'malformed' } },
      });
    } catch (error) {
      caughtError = error;
    }

    expect(caughtError).toBeInstanceOf(ApplicationFailure);
    expect((caughtError as ApplicationFailure).nonRetryable).toBe(true);
    expect((caughtError as ApplicationFailure).type).toBe('SupplierMalformedJson');
  });

  test('propagates cancellationSignal to abort slow in-flight HTTP requests', async () => {
    const env = new MockActivityEnvironment();

    const runPromise = env.run(fetchSupplierHotels, makeSupplier('supplierA'), {
      ...baseRequest,
      supplierOverrides: { supplierA: { mode: 'slow', delayMs: 8000 } },
    });

    const cancelTimer = setTimeout(() => {
      env.cancel();
    }, 100);

    try {
      await expect(runPromise).rejects.toBeInstanceOf(CancelledFailure);
    } finally {
      clearTimeout(cancelTimer);
    }
  });
});
