/**
 * Express API and mock supplier integration tests using Supertest and Node's http module.
 */

import http from 'http';
import type { AddressInfo } from 'net';
import request from 'supertest';
import { createApp, type StartedWorkflowHandle } from '../src/api/server';
import { resetMockSupplierState } from '../src/mock/suppliers';
import type { SearchRequest, SearchResponse } from '../src/types';

describe('Express API routes', () => {
  beforeEach(() => {
    resetMockSupplierState();
  });

  test('GET /health returns 200 ok', async () => {
    const app = createApp();
    const res = await request(app).get('/health');

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
  });

  test('POST /api/search-hotels returns 400 for missing city', async () => {
    const app = createApp();
    const res = await request(app)
      .post('/api/search-hotels')
      .send({ city: '   ', checkIn: '2026-12-29', checkOut: '2026-12-31' });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/city/i);
  });

  test('POST /api/search-hotels returns 400 when check-out is on or before check-in', async () => {
    const app = createApp();
    const res = await request(app)
      .post('/api/search-hotels')
      .send({ city: 'Delhi', checkIn: '2026-12-30', checkOut: '2026-12-30' });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/check-out/i);
  });

  test('POST /api/search-hotels trims city and returns 200 on success', async () => {
    let receivedRequest: SearchRequest | null = null;
    const expectedResponse: SearchResponse = {
      status: 'found',
      currency: 'INR',
      bestOffer: {
        hotelId: 'a1',
        name: 'Grand Delhi Residency',
        price: 4200,
        supplierId: 'supplierA',
        supplierName: 'Supplier A',
        priority: 1,
      },
      suppliers: [],
    };

    const app = createApp({
      startSearchWorkflow: async (searchReq) => {
        receivedRequest = searchReq;
        return {
          workflowId: 'wf-test-1',
          result: async () => expectedResponse,
          cancel: async () => undefined,
        };
      },
    });

    const res = await request(app)
      .post('/api/search-hotels')
      .send({ city: '  New Delhi  ', checkIn: '2026-12-29', checkOut: '2026-12-31' });

    expect(res.status).toBe(200);
    expect(receivedRequest).toMatchObject({ city: 'New Delhi' });
    expect(res.body.bestOffer.name).toBe('Grand Delhi Residency');
  });

  test('POST /api/search-hotels returns 502 when all suppliers fail', async () => {
    const app = createApp({
      startSearchWorkflow: async () => ({
        workflowId: 'wf-fail-1',
        result: async () => ({
          status: 'error',
          error: 'All hotel suppliers failed to respond. Please try again.',
          suppliers: [],
          currency: 'INR',
        }),
        cancel: async () => undefined,
      }),
    });

    const res = await request(app)
      .post('/api/search-hotels')
      .send({ city: 'Delhi', checkIn: '2026-12-29', checkOut: '2026-12-31' });

    expect(res.status).toBe(502);
    expect(res.body.status).toBe('error');
  });

  test('POST /api/search-hotels returns 200 with "No hotels found" when all suppliers are empty', async () => {
    const app = createApp({
      startSearchWorkflow: async () => ({
        workflowId: 'wf-empty-1',
        result: async () => ({
          status: 'no_hotels',
          message: 'No hotels found',
          suppliers: [],
          currency: 'INR',
        }),
        cancel: async () => undefined,
      }),
    });

    const res = await request(app)
      .post('/api/search-hotels')
      .send({ city: 'Delhi', checkIn: '2026-12-29', checkOut: '2026-12-31' });

    expect(res.status).toBe(200);
    expect(res.body.message).toBe('No hotels found');
  });

  test('client abort/disconnect triggers workflowHandle.cancel()', async () => {
    let cancelCalled = false;
    let resolveWorkflow!: (value: SearchResponse) => void;
    let markStarted!: () => void;
    const workflowStarted = new Promise<void>((resolve) => {
      markStarted = resolve;
    });

    const fakeHandle: StartedWorkflowHandle = {
      workflowId: 'wf-cancel-api-1',
      result: () =>
        new Promise<SearchResponse>((resolve) => {
          resolveWorkflow = resolve;
        }),
      cancel: async () => {
        cancelCalled = true;
        resolveWorkflow({
          status: 'no_hotels',
          message: 'No hotels found',
          suppliers: [],
          currency: 'INR',
        });
      },
    };

    const app = createApp({
      startSearchWorkflow: async () => {
        markStarted();
        return fakeHandle;
      },
    });

    const server = app.listen(0);
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const port = (server.address() as AddressInfo).port;

    try {
      const payload = JSON.stringify({
        city: 'Delhi',
        checkIn: '2026-12-29',
        checkOut: '2026-12-31',
      });

      const req = http.request({
        hostname: '127.0.0.1',
        port,
        path: '/api/search-hotels',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
        },
      });
      req.on('error', () => {
        // Expected when we destroy the socket to simulate client cancellation.
      });
      req.write(payload);
      req.end();

      await workflowStarted;
      req.destroy();

      // Wait briefly for Express to process `res.on('close')`.
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(cancelCalled).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe('Mock supplier routes', () => {
  const app = createApp();

  beforeEach(() => {
    resetMockSupplierState();
  });

  test('normal mode returns deterministic cheaper rates by city (Delhi -> A, Mumbai -> B, Goa -> tie)', async () => {
    const delhiA = await request(app).get('/supplierA/hotels?city=delhi');
    const delhiB = await request(app).get('/supplierB/hotels?city=delhi');
    expect(delhiA.body[0].price).toBeLessThan(delhiB.body[0].price);

    const mumbaiA = await request(app).get('/supplierA/hotels?city=MUMBAI');
    const mumbaiB = await request(app).get('/supplierB/hotels?city=mumbai');
    expect(mumbaiB.body[0].price).toBeLessThan(mumbaiA.body[0].price);

    const goaA = await request(app).get('/supplierA/hotels?city=Goa');
    const goaB = await request(app).get('/supplierB/hotels?city=goa');
    expect(goaA.body[0].price).toBe(goaB.body[0].price);
  });

  test('supports empty, error, bad-request, malformed, and flaky modes via query or header', async () => {
    const emptyRes = await request(app).get('/supplierA/hotels?city=Delhi&mode=empty');
    expect(emptyRes.status).toBe(200);
    expect(emptyRes.body).toEqual([]);

    const errorRes = await request(app)
      .get('/supplierB/hotels?city=Delhi')
      .set('x-mock-mode', 'error');
    expect(errorRes.status).toBe(500);

    const badReqRes = await request(app).get('/supplierA/hotels?city=Delhi&mode=bad-request');
    expect(badReqRes.status).toBe(400);

    const malformedRes = await request(app)
      .get('/supplierA/hotels?city=Delhi&mode=malformed')
      .buffer(true)
      .parse((res, callback) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          data += chunk;
        });
        res.on('end', () => callback(null, data));
      });
    expect(malformedRes.status).toBe(200);
    expect(malformedRes.body).toContain('{invalid-json-payload');

    // Flaky mode fails twice, then succeeds on the 3rd request.
    const try1 = await request(app).get('/supplierA/hotels?city=Delhi&mode=flaky&flakyKey=t1');
    const try2 = await request(app).get('/supplierA/hotels?city=Delhi&mode=flaky&flakyKey=t1');
    const try3 = await request(app).get('/supplierA/hotels?city=Delhi&mode=flaky&flakyKey=t1');
    expect(try1.status).toBe(500);
    expect(try2.status).toBe(500);
    expect(try3.status).toBe(200);
    expect(Array.isArray(try3.body)).toBe(true);
  });
});
