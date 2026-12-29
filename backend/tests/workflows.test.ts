/**
 * Full Temporal workflow integration tests using `@temporalio/testing`.
 *
 * Covers every mandatory basic and advanced scenario plus extra guardrails:
 * 1.  Supplier A cheaper -> returns A
 * 2.  Supplier B cheaper -> returns B
 * 3.  Tie -> Supplier A wins deterministically
 * 4.  Supplier A fails, B succeeds -> returns B
 * 5.  Both fail -> returns structured error
 * 6.  One returns empty [] -> uses available result
 * 7.  Both return empty [] -> returns "No hotels found"
 * 8.  Slow supplier (>5s) -> times out at 5s and proceeds with fast supplier
 * 9.  Flaky supplier (fails 2x then succeeds) -> succeeds within maximumAttempts: 3
 * 10. User cancels mid-way -> workflow stops gracefully and cancels in-flight activities
 * +   Non-retryable 4xx error stops after 1 attempt without retrying
 * +   Adding Supplier C via options works with zero workflow code changes
 */

import { Context } from '@temporalio/activity';
import { WorkflowFailedError } from '@temporalio/client';
import { ActivityFailure, ApplicationFailure, CancelledFailure } from '@temporalio/common';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { Worker, bundleWorkflowCode, type WorkflowBundle } from '@temporalio/worker';
import { DEFAULT_SUPPLIERS } from '../src/config';
import type { Hotel, ResolvedSupplierConfig, SearchRequest, SearchResponse } from '../src/types';

type MockActivityImpl = (
  supplier: ResolvedSupplierConfig,
  request: SearchRequest
) => Promise<Hotel[]>;

/**
 * Checks whether an error thrown in tests represents cancellation.
 */
function isCancelledError(error: unknown): boolean {
  if (error instanceof CancelledFailure) {
    return true;
  }
  if (error instanceof ActivityFailure && error.cause instanceof CancelledFailure) {
    return true;
  }
  return false;
}

const sampleRequest: SearchRequest = {
  city: 'Delhi',
  checkIn: '2026-12-29',
  checkOut: '2026-12-31',
};

describe('searchHotelsWorkflow (Temporal workflow tests)', () => {
  let testEnv: TestWorkflowEnvironment;
  let workflowBundle: WorkflowBundle;

  beforeAll(async () => {
    testEnv = await TestWorkflowEnvironment.createTimeSkipping();
    // Pre-bundle once so all 12 workflow tests reuse the same compiled workflow bundle.
    workflowBundle = await bundleWorkflowCode({
      workflowsPath: require.resolve('../src/temporal/workflows'),
    });
  });

  afterAll(async () => {
    await testEnv.teardown();
  });

  /**
   * Helper that runs `searchHotelsWorkflow` on a temporary worker using a mock activity.
   */
  async function runWithMockActivity(
    fetchSupplierHotels: MockActivityImpl,
    suppliers: ResolvedSupplierConfig[] = DEFAULT_SUPPLIERS
  ): Promise<SearchResponse> {
    const taskQueue = `test-queue-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    const worker = await Worker.create({
      connection: testEnv.nativeConnection,
      taskQueue,
      workflowBundle,
      activities: { fetchSupplierHotels },
    });

    return worker.runUntil(
      testEnv.client.workflow.execute('searchHotelsWorkflow', {
        taskQueue,
        workflowId: `wf-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        args: [sampleRequest, { suppliers }],
      }) as Promise<SearchResponse>
    );
  }

  test('Scenario 1: Supplier A cheaper -> returns A result', async () => {
    const response = await runWithMockActivity(async (supplier) => {
      if (supplier.id === 'supplierA') {
        return [{ hotelId: 'a1', name: 'Hotel A', price: 3200 }];
      }
      return [{ hotelId: 'b1', name: 'Hotel B', price: 4500 }];
    });

    expect(response.status).toBe('found');
    if (response.status === 'found') {
      expect(response.bestOffer.supplierId).toBe('supplierA');
      expect(response.bestOffer.price).toBe(3200);
    }
  });

  test('Scenario 2: Supplier B cheaper -> returns B result', async () => {
    const response = await runWithMockActivity(async (supplier) => {
      if (supplier.id === 'supplierA') {
        return [{ hotelId: 'a1', name: 'Hotel A', price: 5200 }];
      }
      return [{ hotelId: 'b1', name: 'Hotel B', price: 3900 }];
    });

    expect(response.status).toBe('found');
    if (response.status === 'found') {
      expect(response.bestOffer.supplierId).toBe('supplierB');
      expect(response.bestOffer.price).toBe(3900);
    }
  });

  test('Scenario 3: Both return same rate (Tie) -> Supplier A wins deterministically', async () => {
    const response = await runWithMockActivity(async (supplier) => {
      if (supplier.id === 'supplierA') {
        return [{ hotelId: 'a1', name: 'Hotel A', price: 4000 }];
      }
      return [{ hotelId: 'b1', name: 'Hotel B', price: 4000 }];
    });

    expect(response.status).toBe('found');
    if (response.status === 'found') {
      expect(response.bestOffer.supplierId).toBe('supplierA');
      expect(response.bestOffer.price).toBe(4000);
    }
  });

  test('Scenario 4: Supplier A fails, B succeeds -> returns B result', async () => {
    const response = await runWithMockActivity(async (supplier) => {
      if (supplier.id === 'supplierA') {
        throw ApplicationFailure.retryable('Supplier A down (500)', 'SupplierServerError');
      }
      return [{ hotelId: 'b1', name: 'Hotel B', price: 4300 }];
    });

    expect(response.status).toBe('found');
    if (response.status === 'found') {
      expect(response.bestOffer.supplierId).toBe('supplierB');
    }
    const supplierA = response.suppliers.find((s) => s.supplierId === 'supplierA');
    expect(supplierA?.status).toBe('error');
  });

  test('Scenario 5: Both fail -> returns clear error', async () => {
    const response = await runWithMockActivity(async (supplier) => {
      throw ApplicationFailure.retryable(`${supplier.name} down (500)`, 'SupplierServerError');
    });

    expect(response.status).toBe('error');
    if (response.status === 'error') {
      expect(response.error).toMatch(/failed/i);
      expect(response.suppliers).toHaveLength(2);
      expect(response.suppliers.every((s) => s.status === 'error')).toBe(true);
    }
  });

  test('Scenario 6: One returns empty [] -> uses the available result', async () => {
    const response = await runWithMockActivity(async (supplier) => {
      if (supplier.id === 'supplierA') {
        return [];
      }
      return [{ hotelId: 'b1', name: 'Hotel B', price: 3700 }];
    });

    expect(response.status).toBe('found');
    if (response.status === 'found') {
      expect(response.bestOffer.supplierId).toBe('supplierB');
    }
    const supplierA = response.suppliers.find((s) => s.supplierId === 'supplierA');
    expect(supplierA?.status).toBe('empty');
  });

  test('Scenario 7: Both return empty [] -> returns "No hotels found"', async () => {
    const response = await runWithMockActivity(async () => []);

    expect(response.status).toBe('no_hotels');
    if (response.status === 'no_hotels') {
      expect(response.message).toBe('No hotels found');
    }
  });

  test('Scenario 8: One supplier takes >5s -> times out at 5s and proceeds with fast supplier', async () => {
    const startedAt = Date.now();
    let slowActivityCancelled = false;

    const response = await runWithMockActivity(async (supplier) => {
      if (supplier.id === 'supplierA') {
        // Sleep using Temporal's activity context (sending heartbeats just like the real
        // activity does) so the 5s startToClose/scheduleToClose timeout fires accurately.
        const context = Context.current();
        const heartbeatTimer = setInterval(() => {
          if (!context.cancellationSignal.aborted) {
            context.heartbeat('waiting-for-supplierA');
          }
        }, 500);
        try {
          await context.sleep(7000);
          return [{ hotelId: 'a-slow', name: 'Too Slow Hotel', price: 1000 }];
        } catch (error) {
          if (isCancelledError(error) || context.cancellationSignal.aborted) {
            slowActivityCancelled = true;
          }
          throw error;
        } finally {
          clearInterval(heartbeatTimer);
        }
      }
      return [{ hotelId: 'b-fast', name: 'Fast Hotel', price: 4600 }];
    });

    const elapsedMs = Date.now() - startedAt;

    expect(response.status).toBe('found');
    if (response.status === 'found') {
      expect(response.bestOffer.supplierId).toBe('supplierB');
      expect(response.bestOffer.hotelId).toBe('b-fast');
    }
    const supplierA = response.suppliers.find((s) => s.supplierId === 'supplierA');
    expect(supplierA?.status).toBe('error');
    expect(supplierA?.error).toMatch(/timed out/i);
    expect(slowActivityCancelled).toBe(true);
    // In real time this would be 5s (not 15s); in time-skipping it completes almost instantly.
    expect(elapsedMs).toBeLessThan(10000);
  });

  test('Scenario 9: Supplier A fails 2x before succeeding -> succeeds within retry policy (maximumAttempts: 3)', async () => {
    let supplierAAttempts = 0;

    const response = await runWithMockActivity(async (supplier) => {
      if (supplier.id === 'supplierA') {
        supplierAAttempts += 1;
        if (supplierAAttempts <= 2) {
          throw ApplicationFailure.retryable(
            `Transient 500 error #${supplierAAttempts}`,
            'SupplierServerError'
          );
        }
        return [{ hotelId: 'a-recovered', name: 'Recovered Hotel A', price: 2900 }];
      }
      return [{ hotelId: 'b1', name: 'Hotel B', price: 4100 }];
    });

    expect(supplierAAttempts).toBe(3);
    expect(response.status).toBe('found');
    if (response.status === 'found') {
      expect(response.bestOffer.supplierId).toBe('supplierA');
      expect(response.bestOffer.hotelId).toBe('a-recovered');
    }
  });

  test('Scenario 10: User cancels mid-way -> workflow stops gracefully and cancels in-flight activities', async () => {
    const taskQueue = `test-cancel-queue-${Date.now()}`;
    const cancelledSuppliers: string[] = [];
    let startedCount = 0;
    let markBothStarted!: () => void;
    const bothStarted = new Promise<void>((resolve) => {
      markBothStarted = resolve;
    });

    const worker = await Worker.create({
      connection: testEnv.nativeConnection,
      taskQueue,
      workflowBundle,
      activities: {
        fetchSupplierHotels: async (supplier: ResolvedSupplierConfig): Promise<Hotel[]> => {
          const context = Context.current();
          startedCount += 1;
          if (startedCount === 2) {
            markBothStarted();
          }

          return new Promise<Hotel[]>((resolve, reject) => {
            const heartbeatTimer = setInterval(() => {
              if (!context.cancellationSignal.aborted) {
                context.heartbeat(`waiting-${supplier.id}`);
              }
            }, 50);

            const timer = setTimeout(() => {
              clearInterval(heartbeatTimer);
              resolve([{ hotelId: supplier.id, name: supplier.name, price: 4000 }]);
            }, 10000);

            context.cancellationSignal.addEventListener(
              'abort',
              () => {
                clearTimeout(timer);
                clearInterval(heartbeatTimer);
                cancelledSuppliers.push(supplier.id);
                reject(new CancelledFailure(`${supplier.name} cancelled`));
              },
              { once: true }
            );
          });
        },
      },
    });

    await worker.runUntil(async () => {
      const handle = await testEnv.client.workflow.start('searchHotelsWorkflow', {
        taskQueue,
        workflowId: `wf-cancel-${Date.now()}`,
        args: [sampleRequest, { suppliers: DEFAULT_SUPPLIERS }],
      });

      await bothStarted;
      await handle.cancel();

      let caughtError: unknown;
      try {
        await handle.result();
      } catch (error) {
        caughtError = error;
      }

      const wasCancelled =
        isCancelledError(caughtError) ||
        (caughtError instanceof WorkflowFailedError && isCancelledError(caughtError.cause));
      expect(wasCancelled).toBe(true);
    });

    expect(cancelledSuppliers.sort()).toEqual(['supplierA', 'supplierB']);
  });

  test('Extra: non-retryable 4xx error fails on attempt 1 without retrying', async () => {
    let supplierAAttempts = 0;

    const response = await runWithMockActivity(async (supplier) => {
      if (supplier.id === 'supplierA') {
        supplierAAttempts += 1;
        throw ApplicationFailure.nonRetryable('HTTP 400 Bad Request', 'SupplierClientError');
      }
      return [{ hotelId: 'b1', name: 'Hotel B', price: 3999 }];
    });

    expect(supplierAAttempts).toBe(1);
    expect(response.status).toBe('found');
    if (response.status === 'found') {
      expect(response.bestOffer.supplierId).toBe('supplierB');
    }
  });

  test('Extra: adding Supplier C via config works without editing workflow code', async () => {
    const threeSuppliers: ResolvedSupplierConfig[] = [
      ...DEFAULT_SUPPLIERS,
      {
        id: 'supplierC',
        name: 'Supplier C',
        url: 'http://localhost:4000/supplierC/hotels',
        priority: 3,
      },
    ];

    const response = await runWithMockActivity(async (supplier) => {
      if (supplier.id === 'supplierC') {
        return [{ hotelId: 'c1', name: 'Budget Stay C', price: 2100 }];
      }
      return [{ hotelId: supplier.id, name: supplier.name, price: 4000 }];
    }, threeSuppliers);

    expect(response.status).toBe('found');
    if (response.status === 'found') {
      expect(response.bestOffer.supplierId).toBe('supplierC');
      expect(response.bestOffer.price).toBe(2100);
    }
    expect(response.suppliers).toHaveLength(3);
  });
});
