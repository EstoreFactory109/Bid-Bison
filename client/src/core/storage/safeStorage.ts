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
