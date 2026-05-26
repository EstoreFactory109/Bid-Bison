/// <reference types="vite/client" />

/**
 * Typed augmentation for import.meta.env.
 * All variables exposed to the browser MUST be prefixed with VITE_.
 */
interface ImportMetaEnv {
  readonly VITE_API_URL:    string;
  readonly VITE_PHOTO_URL:  string;
  readonly VITE_APP_URL:    string;
  readonly VITE_APP_ENV:    string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
