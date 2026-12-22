/// <reference types="@testing-library/jest-dom" />
/**
 * Bid Bison opened from eStore Factory should feel like one product:
 * - the logo splash (not a "Signing you in" page) while it signs the person in, carrying on where the last splash was;
 * - Account & Settings under the gear, going straight to eStore Factory's account page (no Settings row in the list);
 * - the top-right menu lists only the Amazon FBA Refunds Tool, going to eStore Factory's services page;
 * - a search box in the sidebar finds pages, tabs and account settings (like SellerQI's and Refunzo's);
 * - the start-up splash stays while the app's own splash is up.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ThemeContext } from '../../app/theme/ThemeContext';
import { GlobalContext } from '../../commonContext';

vi.stubEnv('VITE_ESF_URL', 'https://access.esf.example');
const adminSession = vi.hoisted(() => ({ value: false }));
vi.mock('../../core/auth/adminSession', async (orig) => ({
  ...(await orig<typeof import('../../core/auth/adminSession')>()),
  isAdminSession: () => adminSession.value,
}));

// The shared-login exchange never answers here, so the sign-in page stays on its check.
vi.mock('../../core/auth/esfSession', async (orig) => ({
  ...(await orig<typeof import('../../core/auth/esfSession')>()),
  exchangeEsfSession: () => new Promise(() => {}),
}));

const { default: Login } = await import('../../modules/pages/auth');
const { BrandSplash, splashPhaseMs, SPLASH_CYCLE_MS } = await import('../../modules/pages/style');
const { default: OtherAppsMenu } = await import('../../component/other-apps-menu/other-apps-menu');
const { default: Sidebar } = await import('../../modules/layout/sidebar');
const { default: getSidebarPayload } = await import('../../modules/layout/sidebar/lib');
const { buildNavEntries, findNavMatches } = await import('../../modules/layout/sidebar/lib/nav-search');

const seller = (billingOwner: string | null) => ({
  name: 'Test Seller',
  email: 'seller@example.com',
  user_type: 3,
  billing_owner: billingOwner,
});

function renderSidebar(userData: object) {
  localStorage.setItem('user_data', JSON.stringify(userData));
  return render(
    <ThemeContext.Provider value={{ mode: 'dark', toggleTheme: () => {}, setThemeMode: () => {} }}>
      <GlobalContext.Provider
        value={{ data: { user_type: '3', user_data: JSON.stringify(userData) }, updateCommonGlobalVal: () => {} } as never}
      >
        <MemoryRouter initialEntries={['/dashboard']}>
          <Sidebar sidebarToggle={false} setSidebarToggle={() => {}} />
        </MemoryRouter>
      </GlobalContext.Provider>
    </ThemeContext.Provider>,
  );
}

/** Opens the gear card at the foot of the sidebar. */
function openGear(container: HTMLElement) {
  const gear = container.querySelector('.ki-setting-2');
  expect(gear).not.toBeNull();
  fireEvent.click(gear as Element);
}

beforeEach(() => {
  localStorage.setItem('esf_session', '1');
  localStorage.setItem('user_type', '3');
  adminSession.value = false;
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  delete window.__splashT0;
});

describe('the splash', () => {
  it('shows the Bid Bison logo and Powered by eStore Factory, with no sign-in text', () => {
    render(<BrandSplash />);
    const splash = screen.getByTestId('brand-splash');
    expect(splash).toHaveAttribute('aria-label', 'Bid Bison is loading');
    // The logo is drawn as outlines (each path one unit long, so the red line can trace it), then filled.
    const paths = splash.querySelectorAll('.bb-splash-logo svg path');
    expect(paths.length).toBeGreaterThan(10);
    paths.forEach((p) => expect(p).toHaveAttribute('pathLength', '1'));
    expect(splash.querySelectorAll('.bb-logo-main').length).toBeGreaterThan(0);
    expect(screen.getByText('Powered by')).toBeInTheDocument();
    expect(splash.querySelector('img[src="/assets/media/estore_factory_logo.svg"]')).not.toBeNull();
    expect(screen.queryByText(/Signing you in/i)).toBeNull();
  });

  it('shows on the sign-in page while an eStore Factory customer is signed in', () => {
    render(
      <GlobalContext.Provider value={{ data: {}, updateCommonGlobalVal: () => {} } as never}>
        <MemoryRouter initialEntries={['/sign-in']}>
          <Login />
        </MemoryRouter>
      </GlobalContext.Provider>,
    );
    expect(screen.getByTestId('brand-splash')).toBeInTheDocument();
    expect(screen.queryByText(/Signing you in/i)).toBeNull();
    expect(screen.queryByRole('button', { name: /sign in/i })).toBeNull();
  });

  it('keeps the start-up splash up while it shows, and lets it go after', () => {
    const boot = { ready: vi.fn(), hold: vi.fn(), release: vi.fn() };
    window.__bbBoot = boot;
    const { unmount } = render(<BrandSplash />);
    expect(boot.hold).toHaveBeenCalledTimes(1);
    expect(boot.release).not.toHaveBeenCalled();
    unmount();
    expect(boot.release).toHaveBeenCalledTimes(1);
    delete window.__bbBoot;
  });

  it('carries on from the first splash instead of starting again', () => {
    window.__splashT0 = 1000;
    expect(splashPhaseMs(1000)).toBe(0);
    expect(splashPhaseMs(2500)).toBe(1500);
    expect(splashPhaseMs(1000 + SPLASH_CYCLE_MS + 200)).toBe(200);
  });
});

describe('Settings', () => {
  it('is not a row in the sidebar list', () => {
    const keys = getSidebarPayload().users.map((item: { key: string }) => item.key);
    expect(keys).not.toContain('/setting');
  });

  it('an eStore Factory seller gets direct eStore Factory links under the gear', () => {
    const { container } = renderSidebar(seller('esf'));
    openGear(container);
    const link = (name: string) => screen.getByText(name).closest('a');
    expect(link('My Profile')).toHaveAttribute('href', 'https://access.esf.example/account/#account');
    expect(link('Amazon Accounts')).toHaveAttribute('href', 'https://access.esf.example/account/#amazon');
    expect(link('Plans & Billing')).toHaveAttribute('href', 'https://access.esf.example/account/#subscription');
    expect(link('Support')).toHaveAttribute('href', 'https://access.esf.example/account/#support');
  });

  it("a seller who pays Bid Bison directly keeps Bid Bison's own Plans & Billing", () => {
    const { container } = renderSidebar(seller(null));
    openGear(container);
    expect(screen.getByText('Plans & Billing').closest('a')).toBeNull();
    expect(screen.getByText('My Profile').closest('a')).toHaveAttribute('href', 'https://access.esf.example/account/#account');
  });

  it("staff inside an account keep Bid Bison's own settings pages", () => {
    adminSession.value = true;
    const { container } = renderSidebar(seller('esf'));
    openGear(container);
    expect(screen.getByText('My Profile').closest('a')).toBeNull();
    expect(screen.getByText('Account Settings')).toBeInTheDocument();
    expect(screen.queryByText('Amazon Accounts')).toBeNull();
  });
});

describe('the other tools menu', () => {
  it('lists only the Amazon FBA Refunds Tool, going to the services page in the same tab', () => {
    render(<OtherAppsMenu />);
    fireEvent.click(screen.getByRole('button', { name: 'Our other tools' }));
    const items = screen.getAllByRole('menuitem');
    expect(items).toHaveLength(1);
    expect(items[0]).toHaveTextContent('Amazon FBA Refunds Tool');
    expect(items[0]).toHaveAttribute('href', 'https://access.esf.example/service-selection/');
    expect(items[0]).not.toHaveAttribute('target');
    expect(screen.queryByText('SellerQI')).toBeNull();
  });
});

describe('the sidebar search', () => {
  const labels = (query: string, entries = buildNavEntries(getSidebarPayload().users)) =>
    findNavMatches(entries, query).map((e) => e.label);

  it('finds pages by name, by another word for them, and with a small typo', () => {
    expect(labels('harvest')[0]).toBe('Keyword Harvesting');
    expect(labels('campain')).toContain('Campaign');
    expect(labels('change log')[0]).toBe('History');
    expect(labels('zzzz')).toEqual([]);
  });

  it('finds the tabs inside a page', () => {
    expect(labels('rule book')[0]).toBe('Rule Book');
    expect(labels('stock')).toContain('Stock Rules');
  });

  it("never offers a page the person's menu does not have", () => {
    expect(labels('manage user')).not.toContain('Manage User');
    expect(labels('email logs')).toEqual([]);
  });

  it('is in the sidebar and opens eStore Factory account pages for an eStore Factory seller', () => {
    renderSidebar(seller('esf'));
    const box = screen.getByRole('combobox', { name: 'Search pages' });
    fireEvent.change(box, { target: { value: 'billing' } });
    const option = screen.getAllByRole('option')[0];
    expect(option).toHaveTextContent('Plans & Billing');
    expect(option).toHaveTextContent('Account & Settings');
  });

  it('says so when nothing matches', () => {
    renderSidebar(seller('esf'));
    fireEvent.change(screen.getByRole('combobox', { name: 'Search pages' }), { target: { value: 'qqqqqq' } });
    expect(screen.getByText('Nothing matches that. Try another word.')).toBeInTheDocument();
  });
});
