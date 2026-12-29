/**
 * Express API server for the Hotel Rate Comparator.
 *
 * Responsibilities:
 * - Expose GET /health for readiness/liveness checks.
 * - Mount mock supplier routes (/supplierA/hotels and /supplierB/hotels).
 * - Expose POST /api/search-hotels, which validates input, starts a Temporal workflow,
 *   wires client abort/disconnect events to `workflowHandle.cancel()`, and maps the
 *   workflow result to clean HTTP status codes.
 */

import { randomUUID } from 'crypto';
import path from 'path';
import dotenv from 'dotenv';
import cors from 'cors';
import express, { type Express, type Request, type Response } from 'express';
import { Client, Connection, WorkflowFailedError } from '@temporalio/client';
import { ActivityFailure, CancelledFailure } from '@temporalio/common';
import { getRuntimeConfig } from '../config';
import { createMockSuppliersRouter } from '../mock/suppliers';
import type { RuntimeConfig, SearchRequest, SearchResponse } from '../types';
import { validateSearchRequest } from '../utils/validation';

// Load root `.env` if present (does not fail if missing).
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

/**
 * Minimal handle interface returned by a workflow starter.
 * Abstracting this lets API tests inject a fake handle without needing a live Temporal server.
 */
export interface StartedWorkflowHandle {
  workflowId: string;
  result: () => Promise<SearchResponse>;
  cancel: () => Promise<void>;
}

/**
 * Function that starts the `searchHotelsWorkflow` for a validated request.
 */
export type WorkflowStarter = (request: SearchRequest) => Promise<StartedWorkflowHandle>;

/**
 * Optional dependencies accepted by `createApp()` for testing or custom wiring.
 */
export interface CreateAppOptions {
  config?: RuntimeConfig;
  startSearchWorkflow?: WorkflowStarter;
}

/**
 * Creates a lazily initialized Temporal workflow starter backed by a single shared Client.
 * Connecting lazily keeps GET /health responsive even if Temporal is not running yet.
 */
function createTemporalWorkflowStarter(config: RuntimeConfig): WorkflowStarter {
  let clientPromise: Promise<Client> | null = null;

  const getClient = async (): Promise<Client> => {
    if (!clientPromise) {
      clientPromise = Connection.connect({ address: config.temporalAddress })
        .then((connection) => new Client({ connection, namespace: config.temporalNamespace }))
        .catch((error) => {
          // Reset cache so the next request retries connecting once Temporal is started.
          clientPromise = null;
          throw error;
        });
    }
    return clientPromise;
  };

  return async (request: SearchRequest): Promise<StartedWorkflowHandle> => {
    const client = await getClient();
    const workflowId = `hotel-search-${randomUUID()}`;

    const handle = await client.workflow.start('searchHotelsWorkflow', {
      taskQueue: config.taskQueue,
      workflowId,
      args: [
        request,
        {
          suppliers: config.suppliers,
          activityTimeout: config.activityTimeout,
          scheduleToCloseTimeout: config.scheduleToCloseTimeout,
          retryPolicy: config.retryPolicy,
        },
      ],
    });

    return {
      workflowId: handle.workflowId,
      result: () => handle.result() as Promise<SearchResponse>,
      cancel: async () => {
        await handle.cancel();
      },
    };
  };
}

/**
 * Checks whether an error thrown while waiting on a Temporal workflow represents cancellation.
 * Inspects CancelledFailure and wrapped ActivityFailure / WorkflowFailedError causes directly
 * so Express code does not need to import `@temporalio/workflow`.
 */
function isWorkflowCancelledError(error: unknown): boolean {
  if (error instanceof CancelledFailure) {
    return true;
  }
  if (error instanceof ActivityFailure && error.cause instanceof CancelledFailure) {
    return true;
  }
  if (error instanceof WorkflowFailedError) {
    if (error.cause instanceof CancelledFailure) {
      return true;
    }
    if (error.cause instanceof ActivityFailure && error.cause.cause instanceof CancelledFailure) {
      return true;
    }
  }
  return false;
}

/**
 * Constructs and configures the Express application without starting the HTTP listener.
 * Exported so Jest + Supertest can test all HTTP routes cleanly in-memory.
 */
export function createApp(options: CreateAppOptions = {}): Express {
  const config = options.config ?? getRuntimeConfig();
  const startSearchWorkflow =
    options.startSearchWorkflow ?? createTemporalWorkflowStarter(config);

  const app = express();

  app.use(
    cors({
      origin: config.corsOrigins,
      methods: ['GET', 'POST', 'OPTIONS'],
    })
  );
  app.use(express.json());

  /**
   * Health check endpoint for monitoring and quick local smoke tests.
   */
  app.get('/health', (_req: Request, res: Response) => {
    res.status(200).json({
      status: 'ok',
      service: 'hotel-rate-comparator-api',
      timestamp: new Date().toISOString(),
    });
  });

  // Mount mock supplier routes (/supplierA/hotels and /supplierB/hotels).
  app.use(createMockSuppliersRouter());

  /**
   * Starts a Temporal workflow to compare hotel rates across all configured suppliers.
   * Aborting the HTTP request (Cancel button or closing the tab) cancels the workflow.
   */
  app.post('/api/search-hotels', async (req: Request, res: Response) => {
    const validation = validateSearchRequest(req.body);
    if (!validation.valid) {
      res.status(400).json({
        status: 'error',
        error: validation.error,
        suppliers: [],
        currency: 'INR',
      });
      return;
    }

    let handle: StartedWorkflowHandle | null = null;
    let clientDisconnected = false;
    let cancelSent = false;

    const cancelWorkflowIfNeeded = () => {
      if (cancelSent || !handle) {
        return;
      }
      cancelSent = true;
      handle.cancel().catch((cancelError) => {
        console.warn(
          `[API] Could not cancel workflow ${handle?.workflowId} (it may have already finished):`,
          cancelError instanceof Error ? cancelError.message : cancelError
        );
      });
    };

    // IMPORTANT NODE.JS SUBTLETY:
    // Do NOT listen to `req.on('close')` here! In Node 18+, `req` emits 'close' as soon
    // as the JSON request body finishes being read—even while the client is still waiting.
    // Checking `res.on('close')` with `!res.writableEnded` only triggers when the client
    // actually disconnects or aborts before the response is sent.
    const onResponseClose = () => {
      if (!res.writableEnded) {
        clientDisconnected = true;
        cancelWorkflowIfNeeded();
      }
    };
    res.on('close', onResponseClose);

    try {
      handle = await startSearchWorkflow(validation.value);

      // If the user cancelled while the workflow was still starting, cancel immediately.
      if (clientDisconnected) {
        cancelWorkflowIfNeeded();
        return;
      }

      const result = await handle.result();

      if (clientDisconnected || res.writableEnded) {
        return;
      }

      if (result.status === 'error') {
        res.status(502).json(result);
        return;
      }

      res.status(200).json(result);
    } catch (error) {
      if (clientDisconnected || res.writableEnded) {
        return;
      }

      if (isWorkflowCancelledError(error)) {
        res.status(499).json({
          status: 'error',
          error: 'Search was cancelled.',
          suppliers: [],
          currency: 'INR',
        });
        return;
      }

      const message = error instanceof Error ? error.message : 'Unexpected server error.';
      const isTemporalUnavailable =
        message.includes('Failed to connect') ||
        message.includes('ECONNREFUSED') ||
        message.includes('UNAVAILABLE');

      res.status(isTemporalUnavailable ? 503 : 500).json({
        status: 'error',
        error: isTemporalUnavailable
          ? 'Temporal server is unavailable. Start Temporal and the worker, then try again.'
          : message,
        suppliers: [],
        currency: 'INR',
      });
    } finally {
      res.removeListener('close', onResponseClose);
    }
  });

  // Clean 404 JSON response for unknown endpoints.
  app.use((_req: Request, res: Response) => {
    res.status(404).json({
      status: 'error',
      error: 'Route not found.',
    });
  });

  return app;
}

/**
 * Starts the HTTP server when this file is executed directly.
 */
if (require.main === module) {
  const config = getRuntimeConfig();
  const app = createApp({ config });

  app.listen(config.port, () => {
    console.log(`[API Server] Listening on http://localhost:${config.port}`);
    console.log(`[API Server] Health check: http://localhost:${config.port}/health`);
    console.log(
      `[API Server] Mock suppliers: ${config.suppliers.map((s) => s.url).join(', ')}`
    );
  });
}
