const read = (storage: Storage, key: string): string | null => {
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
};

const readJson = <T = unknown>(storage: Storage, key: string): T | null => {
  try {
    const raw = storage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
};

const write = (storage: Storage, key: string, value: string): void => {
  try {
    storage.setItem(key, value);
  } catch {
    // quota exceeded or private mode
  }
};

const writeJson = (storage: Storage, key: string, value: unknown): void => {
  try {
    storage.setItem(key, JSON.stringify(value));
  } catch {
    // quota exceeded or private mode
  }
};

const remove = (storage: Storage, key: string): void => {
  try {
    storage.removeItem(key);
  } catch {
    // noop
  }
};

const clearStorage = (storage: Storage): void => {
  try {
    storage.clear();
  } catch {
    // noop
  }
};

export const safeLocal = {
  get: (key: string) => read(localStorage, key),
  getJson: <T = unknown>(key: string) => readJson<T>(localStorage, key),
  set: (key: string, value: string) => write(localStorage, key, value),
  setJson: (key: string, value: unknown) => writeJson(localStorage, key, value),
  remove: (key: string) => remove(localStorage, key),
  clear: () => clearStorage(localStorage),
};

export const safeSession = {
  get: (key: string) => read(sessionStorage, key),
  getJson: <T = unknown>(key: string) => readJson<T>(sessionStorage, key),
  set: (key: string, value: string) => write(sessionStorage, key, value),
  setJson: (key: string, value: unknown) => writeJson(sessionStorage, key, value),
  remove: (key: string) => remove(sessionStorage, key),
  clear: () => clearStorage(sessionStorage),
};

// ── Cookie helpers ────────────────────────────────────────────────────────────
// Used for auth tokens so they're not accessible to third-party scripts via
// localStorage. Cookies are scoped to Path=/ with SameSite=Strict.
// On HTTPS the Secure flag is added automatically.

const COOKIE_DEFAULT_DAYS = 7;

const isSecure = (): boolean =>
  typeof location !== 'undefined' && location.protocol === 'https:';

const cookieGet = (name: string): string | null => {
  try {
    const match = document.cookie.match(
      new RegExp('(?:^|; )' + encodeURIComponent(name) + '=([^;]*)')
    );
    return match ? decodeURIComponent(match[1]) : null;
  } catch {
    return null;
  }
};

const cookieSet = (name: string, value: string, days = COOKIE_DEFAULT_DAYS): void => {
  try {
    const expires = new Date(Date.now() + days * 864e5).toUTCString();
    const secure  = isSecure() ? '; Secure' : '';
    document.cookie =
      `${encodeURIComponent(name)}=${encodeURIComponent(value)}` +
      `; expires=${expires}; Path=/; SameSite=Strict${secure}`;
  } catch {
    // private mode or SSR — silently ignore
  }
};

const cookieRemove = (name: string): void => {
  try {
    const secure = isSecure() ? '; Secure' : '';
    document.cookie =
      `${encodeURIComponent(name)}=` +
      `; expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/; SameSite=Strict${secure}`;
  } catch {
    // noop
  }
};

export const safeCookie = {
  get:    (name: string)                      => cookieGet(name),
  set:    (name: string, value: string, days?: number) => cookieSet(name, value, days),
  remove: (name: string)                      => cookieRemove(name),
};
