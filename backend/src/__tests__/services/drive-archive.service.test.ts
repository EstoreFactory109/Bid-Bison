/**
 * Weekly emails copied to Google Drive: which emails, where they go, and that a Drive
 * failure never reaches the sender.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const findByEmail = vi.fn();
vi.mock('../../repositories/user.repository.js', () => ({ userRepository: { findByEmail } }));
vi.mock('../../repositories/email-log.repository.js', () => ({ emailLogRepository: {} }));
vi.mock('../../services/google-drive-connection.service.js', () => ({ googleDriveClient: {} }));

const { createDriveArchive, cleanFileName, reportWeek, WEEKLY_EMAIL_NAMES } = await import('../../services/drive-archive.service.js');
const driveClientModule = await import('../../lib/google-drive.client.js');
const { parseServiceAccount } = driveClientModule;

function fakeDrive(configured = true, existing: { id: string; name: string } | null = null, takenNames: string[] = []) {
  let n = 0;
  return {
    isConfigured: vi.fn(async () => configured),
    rootFolder: vi.fn(async () => 'ROOT'),
    findFolder: vi.fn(async () => existing),
    folderNameTaken: vi.fn(async (_parent: string, name: string) => takenNames.includes(name)),
    createFolder: vi.fn(async (name: string) => `folder:${name}:${++n}`),
    rename: vi.fn(async () => undefined),
    findOrCreateFolder: vi.fn(async (name: string) => `folder:${name}:${++n}`),
    putFile: vi.fn(async () => `file:${++n}`),
  };
}

const sentAt = new Date('2026-11-30T08:12:00Z'); // a Monday: the report covers 23 to 29 Nov
const pdf = Buffer.from('%PDF-1.4');
const report = (extra: Record<string, unknown> = {}) => ({
  emailName: 'Weekly report',
  to: 'seller@example.com',
  subject: 'Acme, Amazon.com weekly report',
  attachments: [{ filename: 'weekly-report-2026-11-30.pdf', content: pdf, contentType: 'application/pdf' }],
  label: 'Amazon.com weekly report',
  sentAt,
  ...extra,
});

beforeEach(() => {
  findByEmail.mockReset();
  findByEmail.mockResolvedValue({ id: 192, email: 'seller@example.com', company_name: 'Acme', seller_name: null, name: 'Sam' });
});

describe('archiveEmail', () => {
  it('saves the PDF as Brand / week / report', async () => {
    const drive = fakeDrive();
    const ok = await createDriveArchive(drive).archiveEmail(report());
    expect(ok).toBe(true);
    expect(drive.createFolder).toHaveBeenCalledWith('Acme', 'ROOT', { bbUserId: '192' });
    expect(drive.findOrCreateFolder).toHaveBeenCalledWith('2026-11-23 to 2026-11-29', 'folder:Acme:1', 'bbWeek', '2026-11-23');
    expect(drive.putFile).toHaveBeenCalledWith(
      'Amazon.com weekly report - 2026-11-23 to 2026-11-29.pdf', 'application/pdf', pdf, 'folder:2026-11-23 to 2026-11-29:2',
    );
  });

  it('puts every marketplace of a week in the same week folder', async () => {
    const drive = fakeDrive();
    const archive = createDriveArchive(drive);
    await archive.archiveEmail(report());
    await archive.archiveEmail(report({ label: 'Amazon.co.uk weekly report' }));
    expect(drive.createFolder).toHaveBeenCalledTimes(1);
    expect(drive.findOrCreateFolder).toHaveBeenCalledTimes(1);
    expect(drive.putFile).toHaveBeenCalledTimes(2);
    expect(drive.putFile).toHaveBeenLastCalledWith(
      'Amazon.co.uk weekly report - 2026-11-23 to 2026-11-29.pdf', 'application/pdf', pdf, 'folder:2026-11-23 to 2026-11-29:2',
    );
  });

  it('saves nothing for a weekly email without a PDF', async () => {
    const drive = fakeDrive();
    const ok = await createDriveArchive(drive).archiveEmail(report({ emailName: 'AI weekly summary', attachments: undefined }));
    expect(ok).toBe(false);
    expect(drive.rootFolder).not.toHaveBeenCalled();
  });

  it('reuses the brand folder and renames it when the brand changed', async () => {
    findByEmail.mockResolvedValue({ id: 192, email: 'seller@example.com', company_name: 'Acme Ltd', seller_name: null, name: 'Sam' });
    const drive = fakeDrive(true, { id: 'B1', name: 'Acme' });
    await createDriveArchive(drive).archiveEmail(report());
    expect(drive.createFolder).not.toHaveBeenCalled();
    expect(drive.rename).toHaveBeenCalledWith('B1', 'Acme Ltd');
  });

  it('names a second account with the same brand "Brand (user id)"', async () => {
    const drive = fakeDrive(true, null, ['Acme']);
    await createDriveArchive(drive).archiveEmail(report());
    expect(drive.createFolder).toHaveBeenCalledWith('Acme (user 192)', 'ROOT', { bbUserId: '192' });
  });

  it('falls back to seller name, then name, for the brand', async () => {
    findByEmail.mockResolvedValue({ id: 7, email: 'seller@example.com', company_name: null, seller_name: null, name: 'Sam Lee' });
    const drive = fakeDrive();
    await createDriveArchive(drive).archiveEmail(report());
    expect(drive.createFolder).toHaveBeenCalledWith('Sam Lee', 'ROOT', { bbUserId: '7' });
  });

  it('ignores emails that are not weekly emails', async () => {
    const drive = fakeDrive();
    expect(await createDriveArchive(drive).archiveEmail(report({ emailName: 'OTP verification' }))).toBe(false);
    expect(drive.putFile).not.toHaveBeenCalled();
  });

  it('does nothing when Drive is not connected', async () => {
    const drive = fakeDrive(false);
    expect(await createDriveArchive(drive).archiveEmail(report())).toBe(false);
    expect(drive.rootFolder).not.toHaveBeenCalled();
  });

  it('files an address with no user under Unknown recipient', async () => {
    findByEmail.mockResolvedValue(undefined);
    const drive = fakeDrive();
    await createDriveArchive(drive).archiveEmail(report({ to: 'nobody@example.com' }));
    expect(drive.createFolder).toHaveBeenCalledWith('Unknown recipient', 'ROOT', { bbUserId: 'unknown' });
  });

  it('resolves false instead of throwing when Drive fails', async () => {
    const drive = fakeDrive();
    drive.putFile.mockRejectedValue(new Error('quota'));
    await expect(createDriveArchive(drive).archiveEmail(report())).resolves.toBe(false);
  });

  it('covers the four weekly seller emails', () => {
    expect([...WEEKLY_EMAIL_NAMES].sort()).toEqual(['AI weekly summary', 'Flow 5 · Weekly report', 'Weekly performance', 'Weekly report']);
  });
});

describe('reportWeek', () => {
  it('is the 7 days before the send day', () => {
    expect(reportWeek(sentAt)).toEqual({ start: '2026-11-23', end: '2026-11-29' });
  });
});

describe('cleanFileName', () => {
  it('removes slashes, control characters and extra spaces', () => {
    expect(cleanFileName('a/b\\c\n  d')).toBe('a-b-c d');
    expect(cleanFileName('')).toBe('report');
  });
});

describe('parseServiceAccount', () => {
  const key = { client_email: 'bb@proj.iam.gserviceaccount.com', private_key: '-----BEGIN PRIVATE KEY-----\\nabc\\n-----END PRIVATE KEY-----\\n' };
  it('reads raw JSON and turns escaped new lines into real ones', () => {
    expect(parseServiceAccount(JSON.stringify(key))?.private_key).toContain('\nabc\n');
  });
  it('reads base64 JSON', () => {
    expect(parseServiceAccount(Buffer.from(JSON.stringify(key)).toString('base64'))?.client_email).toBe(key.client_email);
  });
  it('returns null for unset or unreadable values', () => {
    expect(parseServiceAccount(undefined)).toBeNull();
    expect(parseServiceAccount('not a key')).toBeNull();
  });
});

describe('GoogleDriveClient sign-in mode', () => {
  const { GoogleDriveClient } = driveClientModule;
  const sa = JSON.stringify({ client_email: 'bb@p.iam.gserviceaccount.com', private_key: 'k' });

  it('uses OAuth when the client id, secret and refresh token are all set', async () => {
    const c = new GoogleDriveClient({ GDRIVE_CLIENT_ID: 'id', GDRIVE_CLIENT_SECRET: 's', GDRIVE_REFRESH_TOKEN: 'r', GOOGLE_DRIVE_SERVICE_ACCOUNT: sa });
    expect(await c.mode()).toBe('oauth');
    expect(await c.isConfigured()).toBe(true);
  });

  it('is not configured with only the OAuth client id and secret', async () => {
    expect(await new GoogleDriveClient({ GDRIVE_CLIENT_ID: 'id', GDRIVE_CLIENT_SECRET: 's' }).isConfigured()).toBe(false);
  });

  it('needs a folder id for a service account', async () => {
    expect(await new GoogleDriveClient({ GOOGLE_DRIVE_SERVICE_ACCOUNT: sa }).isConfigured()).toBe(false);
    expect(await new GoogleDriveClient({ GOOGLE_DRIVE_SERVICE_ACCOUNT: sa, GOOGLE_DRIVE_WEEKLY_FOLDER_ID: 'F' }).mode()).toBe('service_account');
  });

  it('refreshes the OAuth token and creates its own root folder once when no folder id is set', async () => {
    const calls: Array<{ url: string; body?: string }> = [];
    const fetchMock = vi.fn(async (url: string, init?: { body?: unknown }) => {
      calls.push({ url, body: typeof init?.body === 'string' ? init.body : undefined });
      if (url.startsWith('https://oauth2.googleapis.com/token')) return new Response(JSON.stringify({ access_token: 'AT', expires_in: 3600 }));
      if (url.includes('/drive/v3/files?q=')) return new Response(JSON.stringify({ files: [] }));
      return new Response(JSON.stringify({ id: 'ROOT1' }));
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const c = new GoogleDriveClient({ GDRIVE_CLIENT_ID: 'id', GDRIVE_CLIENT_SECRET: 's', GDRIVE_REFRESH_TOKEN: 'r' });
      expect(await c.rootFolder()).toBe('ROOT1');
      expect(await c.rootFolder()).toBe('ROOT1');
      expect(calls.filter((x) => x.url.startsWith('https://oauth2.googleapis.com/token'))).toHaveLength(1);
      expect(calls[0]?.body).toContain('grant_type=refresh_token');
      expect(calls.filter((x) => x.url.includes('/drive/v3/files'))).toHaveLength(2); // one search, one create
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('uses the configured folder id without calling Google', async () => {
    const c = new GoogleDriveClient({ GDRIVE_CLIENT_ID: 'id', GDRIVE_CLIENT_SECRET: 's', GDRIVE_REFRESH_TOKEN: 'r', GOOGLE_DRIVE_WEEKLY_FOLDER_ID: 'F' });
    expect(await c.rootFolder()).toBe('F');
  });
});

describe('GoogleDriveClient stored token', () => {
  const { GoogleDriveClient } = driveClientModule;

  it('prefers the token saved from the admin panel over the env one', async () => {
    const bodies: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: { body?: unknown }) => {
      bodies.push(String(init?.body ?? ''));
      return new Response(JSON.stringify({ access_token: 'AT', expires_in: 3600, id: 'X', files: [{ id: 'R' }] }));
    }));
    try {
      const c = new GoogleDriveClient(
        { GDRIVE_CLIENT_ID: 'id', GDRIVE_CLIENT_SECRET: 's', GDRIVE_REFRESH_TOKEN: 'env-token' },
        { storedRefreshToken: async () => 'panel-token' },
      );
      await c.rootFolder();
      expect(bodies[0]).toContain('refresh_token=panel-token');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('is configured from the saved token alone (no env refresh token)', async () => {
    const c = new GoogleDriveClient({ GDRIVE_CLIENT_ID: 'id', GDRIVE_CLIENT_SECRET: 's' }, { storedRefreshToken: async () => 'panel-token' });
    expect(await c.isConfigured()).toBe(true);
  });
});
