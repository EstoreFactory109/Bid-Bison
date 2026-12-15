/**
 * eStore Factory sellers manage profile, Amazon accounts, plans and support on eStore Factory's account page;
 * Bid Bison's own pages hand off there. Staff inside an account, agencies and Bid Bison logins keep Bid Bison's pages.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.stubEnv('VITE_ESF_URL', 'https://access.esf.example');
const adminSession = vi.hoisted(() => ({ value: false }));
vi.mock('../../core/auth/adminSession', async (orig) => ({
  ...(await orig<typeof import('../../core/auth/adminSession')>()),
  isAdminSession: () => adminSession.value,
}));

const { EsfAccountGate, esfTabFor } = await import('../../modules/pages/setting/esf-account-redirect');
const { esfAccountUrl, usesEsfAccountPages } = await import('../../core/auth/esfSession');

const replace = vi.fn();
beforeEach(() => {
  localStorage.setItem('esf_session', '1');
  localStorage.setItem('user_type', '3');
  adminSession.value = false;
  replace.mockClear();
  vi.stubGlobal('location', { ...window.location, replace });
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe('esfTabFor', () => {
  it.each([
    ['/setting', '', 'account'],
    ['/profile', '', 'account'],
    ['/setting', '?tab=accounts', 'amazon'],
    ['/add-amazon-account', '', 'amazon'],
    ['/subscription-plan', '', 'subscription'],
    ['/subscription/checkout-success', '', 'subscription'],
    ['/subscription/checkout-cancel', '', 'subscription'],
    ['/support', '', 'support'],
  ])('%s%s -> %s', (path, search, tab) => {
    expect(esfTabFor(path, search)).toBe(tab);
  });
});

describe('who goes to eStore Factory', () => {
  it('an eStore Factory seller or organization', () => {
    expect(usesEsfAccountPages()).toBe(true);
    localStorage.setItem('user_type', '4');
    expect(usesEsfAccountPages()).toBe(true);
  });
  it('not staff inside the account', () => {
    adminSession.value = true;
    expect(usesEsfAccountPages()).toBe(false);
  });
  it('not an agency or an admin', () => {
    localStorage.setItem('user_type', '2');
    expect(usesEsfAccountPages()).toBe(false);
    localStorage.setItem('user_type', '1');
    expect(usesEsfAccountPages()).toBe(false);
  });
  it('not a Bid Bison login', () => {
    localStorage.removeItem('esf_session');
    expect(usesEsfAccountPages()).toBe(false);
  });
});

describe('EsfAccountGate', () => {
  const at = (path: string) =>
    render(
      <MemoryRouter initialEntries={[path]}>
        <EsfAccountGate page={<p>Bid Bison page</p>} />
      </MemoryRouter>,
    );

  it('hands an eStore Factory seller to the matching tab', () => {
    localStorage.setItem('user_data', JSON.stringify({ billing_owner: 'esf' }));
    at('/subscription-plan');
    expect(replace).toHaveBeenCalledWith('https://access.esf.example/account/#subscription');
    expect(screen.queryByText('Bid Bison page')).toBeNull();
  });

  it('keeps Plans & Billing here for someone who pays Bid Bison directly, and still moves the profile', () => {
    localStorage.setItem('user_data', JSON.stringify({ billing_owner: null }));
    at('/subscription-plan');
    expect(replace).not.toHaveBeenCalled();
    expect(screen.getByText('Bid Bison page')).toBeTruthy();
  });

  it('moves the profile of a direct payer to eStore Factory', () => {
    localStorage.setItem('user_data', JSON.stringify({ billing_owner: null }));
    at('/profile');
    expect(replace).toHaveBeenCalledWith('https://access.esf.example/account/#account');
  });

  it('keeps Bid Bison\'s page for everyone else', () => {
    localStorage.removeItem('esf_session');
    at('/setting');
    expect(replace).not.toHaveBeenCalled();
    expect(screen.getByText('Bid Bison page')).toBeTruthy();
  });

  it('builds the account address', () => {
    expect(esfAccountUrl('amazon')).toBe('https://access.esf.example/account/#amazon');
  });
});
