import { defineConfig } from 'vitest/config';

/**
 * Vitest configuration — backend.
 *
 * Tests live in `src/__tests__/` (inside `src`) so the base tsconfig's
 * `include: ["src"]` type-checks them and editors give full IntelliSense.
 * Consequence: `pnpm build` compiles them into `dist/`, so a type error in a
 * test fails the build. That is deliberate — untyped fixtures silently drift
 * from the interfaces they stand in for and stop testing the real shape.
 *
 * `globals` stays false: every test file imports { describe, it, expect, vi }
 * from 'vitest' explicitly. The base tsconfig has no `types: ["vitest/globals"]`,
 * and explicit imports keep it that way.
 */
export default defineConfig({
  test: {
    globals: false,
    environment: 'node',
    include: ['src/__tests__/**/*.test.ts'],
    // `dist/` holds a compiled mirror of src (including these tests once built).
    // Vitest 3 excludes dist by default; naming it here keeps that true if the
    // default ever narrows (Vitest 4 dropped several default exclusions).
    exclude: ['**/node_modules/**', '**/dist/**'],
    setupFiles: ['src/__tests__/setup.ts'],

    // Mirrors SellerQI's jest config: no mock state survives a test, which
    // forces the beforeEach re-install discipline that keeps tests independent.
    clearMocks: true,
    mockReset: true,
    restoreMocks: true,
    unstubEnvs: true,
    unstubGlobals: true,

    testTimeout: 10_000,

    // Set before any module is imported, which is the only point early enough
    // for the utils that capture process.env into a module-level const at
    // import time (unsubscribe-token, click-track-token, jwt.config).
    env: {
      NODE_ENV: 'test',
      TZ: 'UTC',
      LOG_LEVEL: 'silent',
      JWT_SECRET: 'test-jwt-secret',
      JWT_ISSUER: 'bidbison',
      JWT_AUDIENCE: 'bidbison-app',
      JWT_ID: 'bidbison-jwt',
      UNSUBSCRIBE_SECRET: 'test-unsubscribe-secret',
      DB_HOST: 'localhost',
      DB_PORT: '3306',
      DB_USER: 'test',
      DB_PASSWORD: 'test',
      DB_NAME: 'esf_test',
      REDIS_HOST: '127.0.0.1',
      REDIS_TLS: 'false',
      STRIPE_SECRET_KEY: 'sk_test_mock',
      STRIPE_WEBHOOK_SECRET: 'whsec_test_mock',
    },

    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      reportsDirectory: 'coverage',
      // Vitest 4 removed `coverage.all`, so an explicit include is the portable
      // way to scope the report to code we actually intend to cover.
      include: [
        'src/utils/**/*.ts',
        'src/middleware/**/*.ts',
        'src/services/**/*.ts',
        'src/lib/**/*.ts',
        'src/constants/**/*.ts',
        'src/config/rule-presets.ts',
      ],
      exclude: ['src/**/*.d.ts', 'src/types/**'],
    },
  },
});
