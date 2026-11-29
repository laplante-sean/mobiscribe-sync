import { defineConfig } from 'vitest/config';

// Launches the real (built) Electron app; run via `npm run test:netaudit`.
export default defineConfig({
  test: { include: ['tests/audit/**/*.test.ts'], environment: 'node', testTimeout: 120000, hookTimeout: 120000 },
});
