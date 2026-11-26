/**
 * Connecting Google Drive from the admin panel (Manage Users -> "Connect Google Drive").
 *
 * 1. `connectUrl(adminId)`: Google's sign-in link. `state` is a short-lived JWT naming the
 *    admin, so the callback cannot be replayed by someone else or after 15 minutes.
 * 2. Google sends the browser back to the redirect URI, a page of the web app
 *    (`/google-drive-callback`), which posts `code` + `state` to `complete()`.
 * 3. `complete()` swaps the code for a refresh token, keeps it in `app_settings`
 *    (encrypted with a key derived from JWT_SECRET), creates the "Bid Bison weekly emails"
 *    folder to prove the sign-in works, and returns its link.
 *
 * Redirect URI: GDRIVE_REDIRECT_URI, else the origin of APP_URL + /google-drive-callback
 * (production: https://members.bidbison.com/google-drive-callback). It must be listed under
 * "Authorized redirect URIs" of the OAuth client in Google Cloud.
 *
 * The weekly-email archive (drive-archive.service.ts) uses `googleDriveClient` from here, so
 * a connection made in the panel takes effect without a restart. A token saved here wins over
 * GDRIVE_REFRESH_TOKEN in the env.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { appSettingsRepository } from '../repositories/app-settings.repository.js';
import { jwtConfig } from '../config/jwt.config.js';
import {
  DEFAULT_ROOT_FOLDER_NAME,
  DRIVE_SCOPE_FILE,
  GoogleDriveClient,
} from '../lib/google-drive.client.js';
import { logger } from '../utils/logger.js';

const TOKEN_KEY = 'gdrive_refresh_token';
const EMAIL_KEY = 'gdrive_account_email';
const CONNECTED_AT_KEY = 'gdrive_connected_at';
const CONNECTED_BY_KEY = 'gdrive_connected_by';

const STATE_PURPOSE = 'gdrive-connect';
const STATE_TTL = '15m';
const TOKEN_CACHE_MS = 60_000;
export const CALLBACK_PATH = '/google-drive-callback';

/** A refusal the admin should read as is (400). */
export class DriveConnectError extends Error {}

// ── Stored token (encrypted at rest) ──────────────────────────────────────────

function cipherKey(): Buffer {
  return createHash('sha256').update(`gdrive:${jwtConfig.secret}`).digest();
}

export function encryptToken(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', cipherKey(), iv);
  const data = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), data.toString('base64')].join(':');
}

/** Null when unreadable (e.g. JWT_SECRET changed): the panel then asks to connect again. */
export function decryptToken(stored: string): string | null {
  const [v, iv, tag, data] = stored.split(':');
  if (v !== 'v1' || !iv || !tag || !data) return null;
  try {
    const d = createDecipheriv('aes-256-gcm', cipherKey(), Buffer.from(iv, 'base64'));
    d.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([d.update(Buffer.from(data, 'base64')), d.final()]).toString('utf8');
  } catch {
    return null;
  }
}

let cached: { value: string | null; at: number } | null = null;

async function storedRefreshToken(): Promise<string | null> {
  if (cached && Date.now() - cached.at < TOKEN_CACHE_MS) return cached.value;
  const raw = await appSettingsRepository.getValue(TOKEN_KEY);
  const value = raw ? decryptToken(raw) : null;
  cached = { value, at: Date.now() };
  return value;
}

export const googleDriveClient = new GoogleDriveClient(process.env, { storedRefreshToken });

// ── Helpers ───────────────────────────────────────────────────────────────────

export function redirectUri(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = (env['GDRIVE_REDIRECT_URI'] ?? '').trim();
  if (explicit) return explicit;
  const appUrl = (env['APP_URL'] ?? '').trim() || 'https://members.bidbison.com/dashboard';
  return `${new URL(appUrl).origin}${CALLBACK_PATH}`;
}

function driveFolderLink(id: string): string {
  return `https://drive.google.com/drive/folders/${id}`;
}

/** The email in Google's id_token (came straight from Google's token endpoint over TLS). */
function emailFromIdToken(idToken: unknown): string | null {
  if (typeof idToken !== 'string') return null;
  const decoded = jwt.decode(idToken) as { email?: unknown } | null;
  return typeof decoded?.email === 'string' ? decoded.email : null;
}

export interface DriveConnectionStatus {
  /** GDRIVE_CLIENT_ID / GDRIVE_CLIENT_SECRET are set, so "Connect" can work. */
  client_configured: boolean;
  connected: boolean;
  /** `admin` = connected from the panel; `env` = GDRIVE_REFRESH_TOKEN or a service account. */
  source: 'admin' | 'env' | null;
  account_email: string | null;
  connected_at: number | null;
  redirect_uri: string;
  /** A token is saved but cannot be read any more (JWT_SECRET changed): connect again. */
  needs_reconnect: boolean;
}

// ── Service ───────────────────────────────────────────────────────────────────

export const googleDriveConnectionService = {
  async status(): Promise<DriveConnectionStatus> {
    const raw = await appSettingsRepository.getValue(TOKEN_KEY);
    const saved = raw ? decryptToken(raw) : null;
    const [email, at] = await Promise.all([
      appSettingsRepository.getValue(EMAIL_KEY),
      appSettingsRepository.getValue(CONNECTED_AT_KEY),
    ]);
    const anyAuth = await googleDriveClient.isConfigured();
    return {
      client_configured: googleDriveClient.oauthClient() !== null,
      connected: anyAuth,
      source: saved && googleDriveClient.oauthClient() ? 'admin' : anyAuth ? 'env' : null,
      account_email: saved ? email : null,
      connected_at: saved && at ? Number(at) : null,
      redirect_uri: redirectUri(),
      needs_reconnect: Boolean(raw && !saved),
    };
  },

  connectUrl(adminId: string | number): string {
    const client = googleDriveClient.oauthClient();
    if (!client) throw new DriveConnectError('GDRIVE_CLIENT_ID and GDRIVE_CLIENT_SECRET are not set on the server.');
    const state = jwt.sign({ sub: String(adminId), purpose: STATE_PURPOSE }, jwtConfig.secret, { expiresIn: STATE_TTL });
    return 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
      client_id: client.clientId,
      redirect_uri: redirectUri(),
      response_type: 'code',
      scope: `${DRIVE_SCOPE_FILE} openid email`,
      access_type: 'offline', // a refresh token
      prompt: 'consent',      // always a new refresh token, even if this account approved before
      include_granted_scopes: 'true',
      state,
    }).toString();
  },

  async complete(adminId: string | number, code: string, state: string): Promise<{ account_email: string | null; folder_url: string }> {
    const client = googleDriveClient.oauthClient();
    if (!client) throw new DriveConnectError('GDRIVE_CLIENT_ID and GDRIVE_CLIENT_SECRET are not set on the server.');
    try {
      const s = jwt.verify(state, jwtConfig.secret) as { sub?: string; purpose?: string };
      if (s.purpose !== STATE_PURPOSE || s.sub !== String(adminId)) throw new Error('mismatch');
    } catch {
      throw new DriveConnectError('This sign-in link has expired or belongs to someone else. Click "Connect Google Drive" again.');
    }

    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        client_id: client.clientId,
        client_secret: client.clientSecret,
        redirect_uri: redirectUri(),
      }).toString(),
      signal: AbortSignal.timeout(30_000),
    });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      logger.warn(`google-drive: code exchange failed (${res.status}): ${String(body['error'])} ${String(body['error_description'] ?? '')}`);
      throw new DriveConnectError(`Google refused the sign-in: ${String(body['error_description'] ?? body['error'] ?? res.status)}`);
    }
    const refreshToken = body['refresh_token'];
    if (typeof refreshToken !== 'string' || !refreshToken) {
      throw new DriveConnectError('Google did not return a refresh token. Remove Bid Bison from the account\'s third-party access (myaccount.google.com/permissions) and connect again.');
    }
    const scopes = String(body['scope'] ?? '');
    if (!scopes.includes('drive')) {
      throw new DriveConnectError('Drive access was not granted. Connect again and tick the Google Drive box on the consent screen.');
    }
    const email = emailFromIdToken(body['id_token']);

    // Keep the previous token until the new one has proven it works.
    const previous = await appSettingsRepository.getValue(TOKEN_KEY);
    await appSettingsRepository.setValue(TOKEN_KEY, encryptToken(refreshToken));
    cached = null;
    googleDriveClient.reset();
    let rootId: string;
    try {
      rootId = await googleDriveClient.rootFolder();
    } catch (err) {
      if (previous) await appSettingsRepository.setValue(TOKEN_KEY, previous);
      else await appSettingsRepository.setValue(TOKEN_KEY, '');
      cached = null;
      googleDriveClient.reset();
      const msg = err instanceof Error ? err.message : String(err);
      logger.warn(`google-drive: connected but could not create the folder: ${msg}`);
      throw new DriveConnectError(
        msg.includes('accessNotConfigured') || msg.includes('has not been used')
          ? 'The Google Drive API is not enabled in the Google Cloud project. Enable it and connect again.'
          : `Signed in, but Google Drive refused to create the "${DEFAULT_ROOT_FOLDER_NAME}" folder. Check the server log.`,
      );
    }

    await Promise.all([
      appSettingsRepository.setValue(EMAIL_KEY, email ?? ''),
      appSettingsRepository.setValue(CONNECTED_AT_KEY, String(Math.floor(Date.now() / 1000))),
      appSettingsRepository.setValue(CONNECTED_BY_KEY, String(adminId)),
    ]);
    logger.info(`google-drive: connected as ${email ?? 'unknown account'} by admin ${adminId}, folder ${rootId}`);
    return { account_email: email, folder_url: driveFolderLink(rootId) };
  },

  /** Uploads a small text file to the root folder: proves the connection end to end. */
  async test(): Promise<{ folder_url: string; file_name: string }> {
    if (!(await googleDriveClient.isConfigured())) throw new DriveConnectError('Google Drive is not connected.');
    const root = await googleDriveClient.rootFolder();
    const name = `Connection test ${new Date().toISOString().slice(0, 19).replace('T', ' ')} UTC.txt`;
    await googleDriveClient.uploadFile(name, 'text/plain', 'Bid Bison can save weekly emails to this folder.\n', root);
    return { folder_url: driveFolderLink(root), file_name: name };
  },

  async folderUrl(): Promise<string | null> {
    if (!(await googleDriveClient.isConfigured())) return null;
    return driveFolderLink(await googleDriveClient.rootFolder());
  },

  /** Revokes the saved token at Google (best effort) and forgets it. Env credentials stay. */
  async disconnect(adminId: string | number): Promise<void> {
    const raw = await appSettingsRepository.getValue(TOKEN_KEY);
    const token = raw ? decryptToken(raw) : null;
    if (token) {
      await fetch('https://oauth2.googleapis.com/revoke', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token }).toString(),
        signal: AbortSignal.timeout(15_000),
      }).catch((err: unknown) => logger.warn(`google-drive: revoke failed: ${String(err)}`));
    }
    await Promise.all([TOKEN_KEY, EMAIL_KEY, CONNECTED_AT_KEY, CONNECTED_BY_KEY].map((k) => appSettingsRepository.setValue(k, '')));
    cached = null;
    googleDriveClient.reset();
    logger.info(`google-drive: disconnected by admin ${adminId}`);
  },
};
