/**
 * Vitest config of the drawing quality runs (docs/architecture/drawing-quality.md): only
 * scripts/quality/*.quality.ts, never part of `npm run test:run`.
 */
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'jsdom',
    include: ['scripts/quality/*.quality.ts'],
    setupFiles: ['src/__tests__/setup.ts'],
    testTimeout: 24 * 3600_000,
    globals: true,
    execArgv: ['--no-experimental-webstorage'],
    server: { deps: { inline: ['@maxgraph/core'] } },
  },
});
