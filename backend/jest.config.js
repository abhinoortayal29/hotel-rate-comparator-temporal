/**
 * Jest configuration for the backend package.
 *
 * Uses ts-jest so TypeScript source and test files run directly without a separate build step.
 * Temporal workflow tests spin up an ephemeral local test server, so testTimeout is raised to 30s.
 */
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/tests'],
  testMatch: ['**/*.test.ts'],
  testTimeout: 30000,
  clearMocks: true,
  verbose: true,
};
