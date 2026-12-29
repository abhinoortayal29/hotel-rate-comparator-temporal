/**
 * Temporal Worker entrypoint.
 *
 * The worker connects to the Temporal server, polls the configured task queue,
 * and executes both `searchHotelsWorkflow` and `fetchSupplierHotels`.
 * Run this process alongside the Express API server (npm run dev:worker).
 */

import path from 'path';
import dotenv from 'dotenv';
import { NativeConnection, Worker } from '@temporalio/worker';
import { getRuntimeConfig } from '../config';
import * as activities from './activities';

// Load root `.env` if present (does not fail if missing).
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

/**
 * Connects to Temporal and starts polling the hotel-rate-search task queue.
 */
async function startWorker(): Promise<void> {
  const config = getRuntimeConfig();

  const connection = await NativeConnection.connect({
    address: config.temporalAddress,
  });

  const worker = await Worker.create({
    connection,
    namespace: config.temporalNamespace,
    taskQueue: config.taskQueue,
    // Works both when running via `tsx` (src/temporal/workflows.ts) and compiled `dist/`.
    workflowsPath: require.resolve('./workflows'),
    activities,
  });

  console.log(
    `[Temporal Worker] Listening on task queue "${config.taskQueue}" at ${config.temporalAddress}`
  );

  // Graceful shutdown ensures in-flight activities stop cleanly on Ctrl+C / SIGTERM.
  const shutdown = () => {
    console.log('[Temporal Worker] Shutting down gracefully...');
    worker.shutdown();
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);

  try {
    await worker.run();
  } finally {
    await connection.close();
  }
}

startWorker().catch((error) => {
  console.error('[Temporal Worker] Fatal startup error:', error);
  process.exit(1);
});
