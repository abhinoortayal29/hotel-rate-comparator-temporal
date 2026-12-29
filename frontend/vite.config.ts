/**
 * Vite configuration for the React frontend.
 *
 * Proxies `/api` and `/health` requests to the Express backend during local development
 * so the browser can use clean relative URLs with zero CORS surprises.
 *
 * Also forwards client aborts (Cancel button / closed tab) to the upstream proxy request
 * so Express receives `res.on('close')` immediately and cancels the Temporal workflow.
 */
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const apiTarget = env.VITE_API_BASE_URL || 'http://localhost:4000';

  return {
    plugins: [react()],
    server: {
      port: 5173,
      proxy: {
        '/api': {
          target: apiTarget,
          changeOrigin: true,
          configure: (proxy) => {
            proxy.on('proxyReq', (proxyReq, _req, res) => {
              // In Node 18+, watch `res.on('close')` with `!res.writableEnded` so
              // client aborts propagate cleanly through Vite's proxy to Express.
              res.once('close', () => {
                if (!res.writableEnded && !proxyReq.destroyed) {
                  proxyReq.destroy();
                }
              });
            });
          },
        },
        '/health': {
          target: apiTarget,
          changeOrigin: true,
        },
      },
    },
  };
});
