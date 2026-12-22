/**
 * One person everywhere: when eStore Factory has someone else signed in (another tab, another app), this Bid Bison tab
 * starts over as that person; staff inside an account and an agency inside a client count as themselves.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { safeCookie, safeLocal } from '../../core/storage/safeStorage';
import { STORAGE_KEYS } from '../../core/storage/storageKeys';

vi.stubEnv('VITE_ESF_URL', 'https://app.esf.example');
vi.stubEnv('VITE_ESF_API_URL', '');
vi.stubEnv('VITE_API_URL', 'https://api.bb.esf.example/api/v1/');

const esf = await import('../../core/auth/esfSession');
const { checkEsfIdentity, sessionOwnerId } = await import('../../core/auth/esfIdentitySync');

const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/=+$/, '');
const tokenFor = (claims: Record<string, unknown>) => `h.${b64(claims)}.s`;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const esfSays = (id: number) => json(200, { success: true, auth_token: 'X', user_data: { id, user_type: 3 } });

let fetchMock: ReturnType<typeof vi.fn>;
let assign: ReturnType<typeof vi.fn>;

beforeEach(() => {
  localStorage.clear();
  assign = vi.fn();
  vi.stubGlobal('location', { ...window.location, protocol: 'http:', assign, replace: vi.fn() });
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  safeLocal.set(STORAGE_KEYS.USER_TYPE, '3');
  localStorage.setItem(esf.ESF_SESSION_FLAG, '1');
});

const seller = (id: number) => {
  safeCookie.set(STORAGE_KEYS.TOKEN, tokenFor({ id: String(id), email: 's@x' }));
  localStorage.setItem('user_data', JSON.stringify({ id, user_type: 3 }));
};

describe('sessionOwnerId', () => {
  it('a seller is themselves', () => {
    seller(12);
    expect(sessionOwnerId()).toBe('12');
  });
  it('staff inside a seller account count as the staff member (imp)', () => {
    safeCookie.set(STORAGE_KEYS.TOKEN, tokenFor({ id: '55', imp: '1' }));
    localStorage.setItem('user_data', JSON.stringify({ id: 55, user_type: 3 }));
    expect(sessionOwnerId()).toBe('1');
  });
  it('an agency inside a client counts as the agency', () => {
    seller(55);
    localStorage.setItem('agency_parent_data', JSON.stringify({ token: 'T', user_data: JSON.stringify({ id: 9, user_type: 2 }) }));
    expect(sessionOwnerId()).toBe('9');
  });
});

describe('checkEsfIdentity', () => {
  it('same person on eStore Factory: nothing happens', async () => {
    seller(12);
    fetchMock.mockResolvedValueOnce(esfSays(12));
    expect(await checkEsfIdentity()).toBe('same');
    expect(assign).not.toHaveBeenCalled();
  });

  it('someone else signed in on eStore Factory: start over as them', async () => {
    seller(12);
    fetchMock.mockResolvedValueOnce(esfSays(40));
    expect(await checkEsfIdentity()).toBe('switched');
    expect(assign).toHaveBeenCalledWith('/sign-in');
    expect(localStorage.getItem('user_data')).toBeNull();
  });

  it('an admin still inside a seller account while eStore Factory now has a seller: start over', async () => {
    safeCookie.set(STORAGE_KEYS.TOKEN, tokenFor({ id: '55', imp: '1' }));
    localStorage.setItem('user_data', JSON.stringify({ id: 55, user_type: 3 }));
    localStorage.setItem('isAdmin', '1');
    fetchMock.mockResolvedValueOnce(esfSays(55)); // the seller themselves signed in on eStore Factory
    expect(await checkEsfIdentity()).toBe('switched');
    expect(assign).toHaveBeenCalledWith('/sign-in');
  });

  it('the admin inside a seller account, still the admin on eStore Factory: keeps going', async () => {
    safeCookie.set(STORAGE_KEYS.TOKEN, tokenFor({ id: '55', imp: '1' }));
    localStorage.setItem('user_data', JSON.stringify({ id: 55, user_type: 3 }));
    fetchMock.mockResolvedValueOnce(json(200, { success: true, auth_token: 'X', user_data: { id: 1, user_type: 1 } }));
    expect(await checkEsfIdentity()).toBe('same');
  });

  it('signed out of eStore Factory: signed out here too', async () => {
    seller(12);
    fetchMock.mockResolvedValue(json(401, { code: 'ESF_NO_SESSION' }));
    expect(await checkEsfIdentity()).toBe('signed-out');
    expect(assign).toHaveBeenCalledWith('https://app.esf.example/sign-in/?service=bidbison');
  });

  it('eStore Factory unreachable: nothing changes', async () => {
    seller(12);
    fetchMock.mockResolvedValueOnce(json(503, { code: 'ESF_UNAVAILABLE' }));
    expect(await checkEsfIdentity()).toBe('unknown');
    expect(assign).not.toHaveBeenCalled();
  });

  it('a Bid Bison password login (not from eStore Factory) is left alone', async () => {
    seller(12);
    localStorage.removeItem(esf.ESF_SESSION_FLAG);
    expect(await checkEsfIdentity()).toBe('skipped');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
