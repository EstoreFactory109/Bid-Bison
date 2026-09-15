/// <reference types="@testing-library/jest-dom" />
/**
 * Tests for the below-laptop-width gate.
 *
 * THE ONE THAT MATTERS MOST is the OAuth exemption. Amazon ends its connect flow
 * by redirecting the browser back to /callbackads (or /callbacksp, or
 * /callback-ads) carrying a SINGLE-USE code, and those pages exchange it as they
 * mount. Somebody who starts the flow on their phone finishes it on their phone.
 * Showing the notice there instead of the page would skip the exchange and burn
 * the code — the connection would fail, and retrying on a laptop would not fix
 * it, because the code is already spent. Everything else is blocked; that step
 * is not.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import MobileGate from '../../modules/layout/mobile-gate';
import { ThemeContext } from '../../app/theme/ThemeContext';
import { brand, darkTokens, lightTokens } from '../../app/theme/tokens';

/** Drives window.matchMedia so the component sees the width we want. */
function setViewport(narrow: boolean) {
  const listeners = new Set<(e: MediaQueryListEvent) => void>();
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: narrow,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: (_: string, cb: (e: MediaQueryListEvent) => void) => listeners.add(cb),
      removeEventListener: (_: string, cb: (e: MediaQueryListEvent) => void) => listeners.delete(cb),
      dispatchEvent: vi.fn(),
    })),
  });
  return listeners;
}

const renderAt = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <MobileGate>
        <div>the app</div>
      </MobileGate>
    </MemoryRouter>,
  );

const NOTICE = /switch to a desktop or laptop/i;

beforeEach(() => setViewport(false));
// This is the first component test in the client, so nothing has set up RTL's
// auto-cleanup globally; unmounting here keeps each render from stacking on the
// previous one's DOM. Done locally rather than in the shared setup so no other
// suite's behaviour changes.
afterEach(cleanup);

describe('MobileGate — the OAuth callbacks must never be blocked', () => {
  for (const path of ['/callbackads', '/callbacksp', '/callback-ads']) {
    it(`renders ${path} even on a phone, so the single-use code is exchanged`, () => {
      setViewport(true);
      renderAt(path);

      expect(screen.getByText('the app')).toBeInTheDocument();
      expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
    });
  }

  it('matches the path case-insensitively, since Amazon echoes the redirect back', () => {
    setViewport(true);
    renderAt('/CallbackAds');

    expect(screen.getByText('the app')).toBeInTheDocument();
  });

  it('does not exempt a path that merely starts with the same letters', () => {
    // /callbackads-settings is not a callback; only the route itself is exempt.
    setViewport(true);
    renderAt('/callbackads-settings');

    expect(screen.queryByText('the app')).not.toBeInTheDocument();
  });
});

describe('MobileGate — what it shows, and when', () => {
  it('shows the app on a desktop-width viewport', () => {
    setViewport(false);
    renderAt('/dashboard');

    expect(screen.getByText('the app')).toBeInTheDocument();
    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
  });

  it('replaces the app with the notice below laptop width', () => {
    setViewport(true);
    renderAt('/dashboard');

    expect(screen.getByText(NOTICE)).toBeInTheDocument();
    expect(screen.queryByText('the app')).not.toBeInTheDocument();
  });

  it('blocks the signed-out pages too, not just the console', () => {
    setViewport(true);
    renderAt('/sign-in');

    expect(screen.getByText(NOTICE)).toBeInTheDocument();
  });

  it('follows the viewport when the window is resized, without a reload', () => {
    const listeners = setViewport(false);
    renderAt('/dashboard');
    expect(screen.getByText('the app')).toBeInTheDocument();

    // act() so React flushes the state change the listener triggers, the same
    // way a real browser resize would.
    act(() => {
      for (const cb of listeners) cb({ matches: true } as MediaQueryListEvent);
    });

    expect(screen.getByText(NOTICE)).toBeInTheDocument();
    expect(screen.queryByText('the app')).not.toBeInTheDocument();
  });
});

describe('MobileGate — degrades safely', () => {
  it('shows the app when matchMedia does not exist at all', () => {
    // Never block a visitor whose browser cannot be measured.
    Object.defineProperty(window, 'matchMedia', { writable: true, value: undefined });
    renderAt('/dashboard');

    expect(screen.getByText('the app')).toBeInTheDocument();
  });
});

describe('MobileGate — follows the app theme', () => {
  /**
   * This screen is the first thing some visitors see, and a white page inside a
   * dark app reads as a crash rather than a message. The colours come from the
   * same tokens every other surface uses, so it cannot drift when the palette
   * changes — which a hand-picked hex value silently would.
   */
  const renderThemed = (mode: 'dark' | 'light') =>
    render(
      <ThemeContext.Provider
        value={{ mode, toggleTheme: () => {}, setThemeMode: () => {} }}
      >
        <MemoryRouter initialEntries={['/dashboard']}>
          <MobileGate>
            <div>the app</div>
          </MobileGate>
        </MemoryRouter>
      </ThemeContext.Provider>,
    );

  /** jsdom normalises every colour it stores to rgb(), so compare in that form. */
  const rgb = (hex: string) => {
    const n = Number.parseInt(hex.replace('#', ''), 16);
    return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
  };

  const screenBg = () =>
    (screen.getByText(NOTICE).closest('div')?.parentElement as HTMLElement).style.background;

  it('paints the dark background in dark mode', () => {
    setViewport(true);
    renderThemed('dark');

    expect(screenBg()).toBe(rgb(darkTokens.appBg));
  });

  it('paints the light background in light mode', () => {
    setViewport(true);
    renderThemed('light');

    expect(screenBg()).toBe(rgb(lightTokens.appBg));
  });

  it('uses the brand colour for the icon, not an Ant Design default', () => {
    setViewport(true);
    const { container } = renderThemed('dark');

    const icon = container.querySelector('.anticon') as HTMLElement;
    expect(icon.style.color).toBe(rgb(brand.primary));
  });

  it('reads the heading at a size meant for a phone, not body text', () => {
    setViewport(true);
    renderThemed('dark');

    expect(Number.parseInt(screen.getByText(NOTICE).style.fontSize, 10)).toBeGreaterThanOrEqual(28);
  });
});
