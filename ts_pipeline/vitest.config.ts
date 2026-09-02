import { defineConfig } from 'vitest/config';

/**
 * Vitest configuration — ts_pipeline.
 *
 * Tests live in `src/__tests__/` so the base tsconfig's `include: ["src/**\/*"]`
 * type-checks them, matching the convention used in backend/. Consequence:
 * `pnpm build` compiles them into `dist/`, so a type error in a test fails the
 * build — deliberate, since untyped fixtures drift from the interfaces they
 * stand in for and stop testing the real shape.
 *
 * Unlike backend/, this package is COMMONJS (`module: "commonjs"`), so relative
 * imports carry no `.js` extension. Vitest handles either, but `vi.mock`
 * specifiers must match the source's spelling exactly.
 *
 * `globals` stays false: every test imports { describe, it, expect, vi } from
 * 'vitest' explicitly, so no ambient types are needed in tsconfig.
 */
export default defineConfig({
  test: {
    globals: false,
    environment: 'node',
    include: ['src/__tests__/**/*.test.ts'],
    // `dist/` holds a compiled mirror of src (these tests included, once built).
    // Vitest 3 excludes it by default; naming it here keeps that true if the
    // default ever narrows.
    exclude: ['**/node_modules/**', '**/dist/**'],
    setupFiles: ['src/__tests__/setup.ts'],

    clearMocks: true,
    mockReset: true,
    restoreMocks: true,
    unstubEnvs: true,
    unstubGlobals: true,

    testTimeout: 10_000,

    // Set before any module is imported — the only point early enough for a
    // module that captures process.env into a top-level const.
    env: {
      NODE_ENV: 'test',
      TZ: 'UTC',
      MASTER_DB_HOST: 'localhost',
      MASTER_DB_USER: 'test',
      MASTER_DB_PASSWORD: 'test',
      MASTER_DB_NAME: 'esf_test',
    },

    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      reportsDirectory: 'coverage',
      include: [
        'src/utils/**/*.ts',
        'src/api/**/*.ts',
        'src/savers/**/*.ts',
        'src/db/**/*.ts',
        'src/types.ts',
      ],
      exclude: ['src/**/*.d.ts', 'src/__tests__/**', 'src/scripts/**', 'src/test.ts'],
    },
  },
});
