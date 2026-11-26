/**
 * Google Drive API v3 client. Two ways to sign in; the first one configured wins:
 *
 * 1. OAuth (a Google user): GDRIVE_CLIENT_ID + GDRIVE_CLIENT_SECRET, and a refresh token saved
 *    when an admin clicks "Connect Google Drive" on Manage Users
 *    (services/google-drive-connection.service.ts), or GDRIVE_REFRESH_TOKEN in the env.
 *    Files are owned by that user, in their My Drive.
 *    Scope drive.file: the app sees only what it created, so with no folder id set it makes
 *    its own root folder ("Bid Bison weekly emails", found again by appProperty).
 *    The consent screen must be Internal or published: in Testing, Google expires the
 *    refresh token after 7 days.
 * 2. Service account: GOOGLE_DRIVE_SERVICE_ACCOUNT (JSON key, raw or base64) +
 *    GOOGLE_DRIVE_WEEKLY_FOLDER_ID, a folder in a Shared Drive the account is a member of
 *    (a service account has no storage quota, so a My Drive folder refuses uploads).
 *
 * GOOGLE_DRIVE_WEEKLY_FOLDER_ID is optional in OAuth mode; when set, the token must be able
 * to see that folder (a folder made by hand needs the full `drive` scope).
 * Nothing configured = `isConfigured()` is false and callers do nothing.
 * Every call sends `supportsAllDrives=true`, so Shared Drives work in both modes.
 */
import jwt from 'jsonwebtoken';
import { logger } from '../utils/logger.js';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const API = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3/files';
export const DRIVE_SCOPE_FULL = 'https://www.googleapis.com/auth/drive';
export const DRIVE_SCOPE_FILE = 'https://www.googleapis.com/auth/drive.file';
/** Name of the root folder the app creates for itself when no folder id is set. */
export const DEFAULT_ROOT_FOLDER_NAME = 'Bid Bison weekly emails';
const ROOT_PROP = 'bbRoot';
const ROOT_VALUE = 'weekly-emails';
const FOLDER_MIME = 'application/vnd.google-apps.folder';

const MAX_ATTEMPTS = 3;
const BASE_DELAY_MS = 1_000;
const REQUEST_TIMEOUT_MS = 60_000;

interface ServiceAccountKey { client_email: string; private_key: string }
interface OAuthCreds { clientId: string; clientSecret: string; refreshToken: string }
type Auth = { kind: 'oauth'; creds: OAuthCreds } | { kind: 'service_account'; key: ServiceAccountKey };

export class GoogleDriveError extends Error {
  constructor(message: string, readonly status: number | null) {
    super(message);
    this.name = 'GoogleDriveError';
  }
}

/** Reads the key from raw JSON or base64 of it; null when unset or unreadable. */
export function parseServiceAccount(raw: string | undefined): ServiceAccountKey | null {
  const text = (raw ?? '').trim();
  if (!text) return null;
  const candidates = text.startsWith('{') ? [text] : [Buffer.from(text, 'base64').toString('utf8')];
  for (const c of candidates) {
    try {
      const k = JSON.parse(c) as Partial<ServiceAccountKey>;
      if (typeof k.client_email === 'string' && typeof k.private_key === 'string') {
        // A key pasted into an .env often carries literal "\n" instead of new lines.
        return { client_email: k.client_email, private_key: k.private_key.replace(/\\n/g, '\n') };
      }
    } catch { /* not JSON */ }
  }
  return null;
}

/** Escapes a value for a Drive `q` string literal. */
function q(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface GoogleDriveClientOptions {
  /**
   * The refresh token saved when an admin connected Drive from the admin panel
   * (services/google-drive-connection.service.ts). Read on every token refresh; when it
   * changes (reconnect with another account) the cached access token and root folder are dropped.
   * Falls back to GDRIVE_REFRESH_TOKEN in the env.
   */
  storedRefreshToken?: () => Promise<string | null>;
}

export class GoogleDriveClient {
  private token: { value: string; until: number } | null = null;
  private rootId: Promise<string> | null = null;
  private lastRefreshToken: string | null = null;
  private warnedBadKey = false;

  constructor(
    private readonly env: NodeJS.ProcessEnv = process.env,
    private readonly opts: GoogleDriveClientOptions = {},
  ) {}

  private str(name: string): string {
    return (this.env[name] ?? '').trim();
  }

  /** The OAuth client id/secret, when set (needed to connect from the admin panel). */
  oauthClient(): { clientId: string; clientSecret: string } | null {
    const clientId = this.str('GDRIVE_CLIENT_ID');
    const clientSecret = this.str('GDRIVE_CLIENT_SECRET');
    return clientId && clientSecret ? { clientId, clientSecret } : null;
  }

  private async oauth(): Promise<OAuthCreds | null> {
    const client = this.oauthClient();
    if (!client) return null;
    const stored = this.opts.storedRefreshToken ? await this.opts.storedRefreshToken().catch(() => null) : null;
    const refreshToken = stored || this.str('GDRIVE_REFRESH_TOKEN');
    if (!refreshToken) return null;
    if (this.lastRefreshToken !== null && this.lastRefreshToken !== refreshToken) this.reset();
    this.lastRefreshToken = refreshToken;
    return { ...client, refreshToken };
  }

  private key(): ServiceAccountKey | null {
    const k = parseServiceAccount(this.env['GOOGLE_DRIVE_SERVICE_ACCOUNT']);
    if (!k && this.env['GOOGLE_DRIVE_SERVICE_ACCOUNT'] && !this.warnedBadKey) {
      this.warnedBadKey = true;
      logger.warn('google-drive: GOOGLE_DRIVE_SERVICE_ACCOUNT is set but is not a readable service account key');
    }
    return k;
  }

  /** OAuth first; a service account only together with a folder id (it has no Drive of its own). */
  private async auth(): Promise<Auth | null> {
    const creds = await this.oauth();
    if (creds) return { kind: 'oauth', creds };
    const key = this.key();
    if (key && this.configuredFolderId()) return { kind: 'service_account', key };
    return null;
  }

  private configuredFolderId(): string | null {
    return this.str('GOOGLE_DRIVE_WEEKLY_FOLDER_ID') || null;
  }

  async mode(): Promise<Auth['kind'] | null> {
    return (await this.auth())?.kind ?? null;
  }

  async isConfigured(): Promise<boolean> {
    return (await this.auth()) !== null;
  }

  /** Drops the cached access token and root folder (after connect / disconnect). */
  reset(): void {
    this.token = null;
    this.rootId = null;
    this.lastRefreshToken = null;
  }

  /**
   * The folder everything goes under: GOOGLE_DRIVE_WEEKLY_FOLDER_ID, or (OAuth only) the
   * app's own folder in the user's My Drive, created on first use. Resolved once per account.
   */
  async rootFolder(): Promise<string> {
    const configured = this.configuredFolderId();
    if (configured) return configured;
    await this.auth(); // notices a changed account before the cached root is reused
    if (!this.rootId) {
      const pending = this.findOrCreateFolder(DEFAULT_ROOT_FOLDER_NAME, 'root', ROOT_PROP, ROOT_VALUE);
      this.rootId = pending;
      pending.catch(() => { if (this.rootId === pending) this.rootId = null; });
    }
    return this.rootId;
  }

  private async exchange(params: Record<string, string>): Promise<string> {
    const res = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params).toString(),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok || typeof body['access_token'] !== 'string') {
      const reason = String(body['error_description'] ?? body['error'] ?? '');
      const hint = body['error'] === 'invalid_grant' && params['grant_type'] === 'refresh_token'
        ? ' The Google Drive sign-in was revoked or expired: connect Google Drive again from the admin panel (Manage Users).'
        : '';
      throw new GoogleDriveError(`Google token request failed (${res.status}): ${reason}.${hint}`, res.status);
    }
    this.token = { value: body['access_token'], until: Date.now() + (Number(body['expires_in'] ?? 3600) - 120) * 1000 };
    return this.token.value;
  }

  private async accessToken(): Promise<string> {
    if (this.token && Date.now() < this.token.until) return this.token.value;
    const auth = await this.auth();
    if (!auth) throw new GoogleDriveError('Google Drive is not configured', null);
    if (auth.kind === 'oauth') {
      return this.exchange({
        grant_type: 'refresh_token',
        client_id: auth.creds.clientId,
        client_secret: auth.creds.clientSecret,
        refresh_token: auth.creds.refreshToken,
      });
    }
    const now = Math.floor(Date.now() / 1000);
    const assertion = jwt.sign(
      { iss: auth.key.client_email, scope: DRIVE_SCOPE_FULL, aud: TOKEN_URL, iat: now, exp: now + 3600 },
      auth.key.private_key,
      { algorithm: 'RS256' },
    );
    return this.exchange({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion });
  }

  /** One Drive request with retries: 429 / 5xx / network errors back off, a 401 refreshes the token once. */
  private async request<T>(url: string, init: { method: string; headers?: Record<string, string>; body?: BodyInit }): Promise<T> {
    let refreshed = false;
    for (let attempt = 1; ; attempt++) {
      let res: Response;
      try {
        const token = await this.accessToken();
        res = await fetch(url, {
          method: init.method,
          headers: { ...(init.headers ?? {}), Authorization: `Bearer ${token}` },
          body: init.body,
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
      } catch (err) {
        if (err instanceof GoogleDriveError || attempt >= MAX_ATTEMPTS) throw err;
        await sleep(BASE_DELAY_MS * 2 ** (attempt - 1));
        continue;
      }
      if (res.ok) return (await res.json()) as T;
      const text = await res.text().catch(() => '');
      if (res.status === 401 && !refreshed) {
        refreshed = true;
        this.token = null;
        continue;
      }
      if ((res.status === 429 || res.status >= 500) && attempt < MAX_ATTEMPTS) {
        await sleep(BASE_DELAY_MS * 2 ** (attempt - 1));
        continue;
      }
      throw new GoogleDriveError(`Google Drive ${init.method} failed (${res.status}): ${text.slice(0, 500)}`, res.status);
    }
  }

  private async list(query: string, pageSize = 1): Promise<Array<{ id: string; name: string }>> {
    const params = new URLSearchParams({
      q: `${query} and trashed = false`, fields: 'files(id,name)', pageSize: String(pageSize),
      supportsAllDrives: 'true', includeItemsFromAllDrives: 'true', corpora: 'allDrives',
    });
    const found = await this.request<{ files?: Array<{ id: string; name: string }> }>(`${API}?${params}`, { method: 'GET' });
    return found.files ?? [];
  }

  /** The folder under `parentId` carrying `appProperties[propKey] = propValue`, or null. */
  async findFolder(parentId: string, propKey: string, propValue: string): Promise<{ id: string; name: string } | null> {
    const rows = await this.list([
      `'${q(parentId)}' in parents`,
      `mimeType = '${FOLDER_MIME}'`,
      `appProperties has { key='${q(propKey)}' and value='${q(propValue)}' }`,
    ].join(' and '));
    return rows[0] ?? null;
  }

  /** Whether `parentId` already holds a folder called `name` (the app sees only its own). */
  async folderNameTaken(parentId: string, name: string): Promise<boolean> {
    const rows = await this.list(`'${q(parentId)}' in parents and mimeType = '${FOLDER_MIME}' and name = '${q(name)}'`);
    return rows.length > 0;
  }

  async createFolder(name: string, parentId: string, appProperties: Record<string, string>): Promise<string> {
    const created = await this.request<{ id: string }>(`${API}?supportsAllDrives=true&fields=id`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, mimeType: FOLDER_MIME, parents: [parentId], appProperties }),
    });
    return created.id;
  }

  async rename(fileId: string, name: string): Promise<void> {
    await this.request(`${API}/${encodeURIComponent(fileId)}?supportsAllDrives=true&fields=id`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    });
  }

  /**
   * The folder under `parentId` carrying `appProperties[propKey] = propValue`, created with
   * `name` when there is none. Matching on the property, not the name, keeps one folder per
   * thing when its display name changes.
   */
  async findOrCreateFolder(name: string, parentId: string, propKey: string, propValue: string): Promise<string> {
    const existing = await this.findFolder(parentId, propKey, propValue);
    return existing ? existing.id : this.createFolder(name, parentId, { [propKey]: propValue });
  }

  /**
   * Uploads `name` into `parentId`, replacing the content of a file of that name already
   * there (a re-sent email overwrites its copy instead of adding a duplicate).
   */
  async putFile(name: string, mimeType: string, content: Buffer | string, parentId: string): Promise<string> {
    const [existing] = await this.list(`'${q(parentId)}' in parents and name = '${q(name)}' and mimeType != '${FOLDER_MIME}'`);
    if (!existing) return this.uploadFile(name, mimeType, content, parentId);
    const res = await this.request<{ id: string }>(
      `${UPLOAD_API}/${encodeURIComponent(existing.id)}?uploadType=media&supportsAllDrives=true&fields=id`,
      { method: 'PATCH', headers: { 'Content-Type': mimeType }, body: new Uint8Array(typeof content === 'string' ? Buffer.from(content, 'utf8') : content) },
    );
    return res.id;
  }

  /** Uploads one file into `parentId`; returns its id. */
  async uploadFile(name: string, mimeType: string, content: Buffer | string, parentId: string): Promise<string> {
    const boundary = `bb-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    const meta = JSON.stringify({ name, parents: [parentId] });
    const body = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n`),
      Buffer.from(`--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`),
      typeof content === 'string' ? Buffer.from(content, 'utf8') : content,
      Buffer.from(`\r\n--${boundary}--`),
    ]);
    const res = await this.request<{ id: string }>(`${UPLOAD_API}?uploadType=multipart&supportsAllDrives=true&fields=id`, {
      method: 'POST',
      headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
      body,
    });
    return res.id;
  }
}

