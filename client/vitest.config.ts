import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

/**
 * Vitest configuration — client.
 *
 * This file OVERRIDES vite.config.ts rather than merging with it, which is
 * deliberate: the production config carries a hand-rolled `treat-tsx-files-as-jsx`
 * plugin (a CRA-migration artifact) that runs every `src/**\/*.ts` through
 * esbuild's TSX loader. No `.ts` file in this codebase actually contains JSX —
 * the 11 that exist hold only generics like `<T = unknown>` — and parsing a
 * plain `.ts` file as TSX makes generic arrow syntax ambiguous. Tests are
 * therefore compiled as plain TS, and `.tsx` files still get JSX from the
 * standard React plugin.
 *
 * `globals` stays false: every test imports { describe, it, expect, vi } from
 * 'vitest' explicitly, so nothing depends on ambient types being configured.
 */
export default defineConfig({
  plugins: [react()],
  test: {
    globals: false,
    environment: 'jsdom',
    include: ['src/__tests__/**/*.test.{ts,tsx}'],
    exclude: ['**/node_modules/**', '**/dist/**'],
    setupFiles: ['src/__tests__/setup.ts'],

    // Matches the backend config and SellerQI's jest setup: no mock state
    // survives a test, which forces the beforeEach re-install discipline.
    clearMocks: true,
    mockReset: true,
    restoreMocks: true,
    unstubEnvs: true,
    unstubGlobals: true,

    testTimeout: 10_000,

    env: {
      TZ: 'UTC',
      VITE_API_URL: 'http://localhost:3000/api/v1/',
      VITE_PHOTO_URL: 'http://localhost:3000',
    },

    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      reportsDirectory: 'coverage',
      include: [
        'src/core/**/*.ts',
        'src/utils/**/*.ts',
        'src/apis/**/*.ts',
        'src/config/index.tsx',
      ],
      exclude: ['src/**/*.d.ts', 'src/__tests__/**'],
    },
  },
});
