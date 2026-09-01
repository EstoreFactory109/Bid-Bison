/**
 * Global test setup — client.
 *
 * jsdom supplies a DOM but not the browser APIs this app touches on import or
 * during render: matchMedia (Ant Design's responsive grid), ResizeObserver and
 * IntersectionObserver (charts and lazy images), and scrollTo. Each is stubbed
 * once here rather than in every test file.
 *
 * localStorage / sessionStorage / document.cookie are deliberately NOT mocked
 * away — jsdom's real implementations are used, and reset between tests. The
 * modules under test (safeStorage, tokenStorage) exist specifically to survive a
 * storage that throws or returns junk, so testing them against a real store
 * exercises the actual read/write path, and the throwing case is simulated only
 * where that behaviour is the subject.
 */

import { afterEach, beforeEach, expect, vi } from 'vitest';
import * as matchers from '@testing-library/jest-dom/matchers';

// Explicit form rather than `import '@testing-library/jest-dom/vitest'`: it
// works identically across jest-dom v5 and v6, so a dependency bump cannot
// silently drop the matchers.
expect.extend(matchers);

// ── Browser APIs jsdom does not implement ─────────────────────────────────────

Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: vi.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })),
});

class ObserverStub {
  observe = vi.fn();
  unobserve = vi.fn();
  disconnect = vi.fn();
  takeRecords = vi.fn(() => []);
}
vi.stubGlobal('ResizeObserver', ObserverStub);
vi.stubGlobal('IntersectionObserver', ObserverStub);

window.scrollTo = vi.fn();

// ── Per-test isolation ────────────────────────────────────────────────────────
// Storage and cookies are process-wide in jsdom, so state written by one test
// would otherwise leak into the next — and `getAuthToken`'s behaviour depends
// entirely on which keys happen to be set.

const clearCookies = () => {
  for (const pair of document.cookie.split(';')) {
    const name = pair.split('=')[0]?.trim();
    if (name) document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/`;
  }
};

const resetBrowserState = () => {
  try {
    localStorage.clear();
    sessionStorage.clear();
  } catch {
    // A test may have replaced storage with a throwing stub; that is its own
    // business and it restores it itself.
  }
  clearCookies();
};

beforeEach(resetBrowserState);
afterEach(resetBrowserState);
