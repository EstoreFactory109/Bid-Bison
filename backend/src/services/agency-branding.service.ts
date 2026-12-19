/**
 * An agency's look on client reports (main-DB `agency_branding`, list #94). The agency sets a
 * name, two colours and a logo once; every report built for one of its clients (and the agency's
 * own account) then carries them instead of Bid Bison's. Read through `forAccount`; a failed read
 * means the plain Bid Bison look, never a failed report.
 */
import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { pool } from '../config/db.js';
import { isAgencyUserType } from '../constants/user-types.js';
import { userManagementRepository } from '../repositories/user-management.repository.js';
import { normalizeBranding, type Branding, type BrandingInput } from '../utils/branding.util.js';
import { logger } from '../utils/logger.js';

export class BrandingError extends Error {
  constructor(message: string, readonly status: number = 400) { super(message); }
}

const rowToBranding = (r: RowDataPacket): Branding => ({
  name: String(r['name']), primary: String(r['primary_color']), accent: String(r['accent_color']),
  logo: r['logo_data'] == null || r['logo_data'] === '' ? null : String(r['logo_data']), version: Number(r['version']),
});

async function load(agencyId: number): Promise<Branding | null> {
  const [rows] = await pool.query<RowDataPacket[]>(
    'SELECT name, primary_color, accent_color, logo_data, version FROM agency_branding WHERE user_id = ?', [agencyId]);
  return rows[0] ? rowToBranding(rows[0]) : null;
}

async function assertAgency(userId: string): Promise<void> {
  const u = await userManagementRepository.findById(userId);
  if (!u || !isAgencyUserType(u.user_type ?? 0)) throw new BrandingError('Only agency accounts can set report branding.', 403);
}

export const agencyBrandingService = {
  async get(agencyId: string): Promise<Branding | null> {
    await assertAgency(agencyId);
    return load(Number(agencyId));
  },

  async save(agencyId: string, body: unknown): Promise<Branding> {
    await assertAgency(agencyId);
    const id = Number(agencyId);
    const current = await load(id);
    const parsed = normalizeBranding(body, current as BrandingInput | null);
    if ('error' in parsed) throw new BrandingError(parsed.error);
    const v = parsed.value;
    const now = Date.now();
    await pool.query<ResultSetHeader>(
      `INSERT INTO agency_branding (user_id, name, primary_color, accent_color, logo_data, version, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE name = VALUES(name), primary_color = VALUES(primary_color), accent_color = VALUES(accent_color),
         logo_data = VALUES(logo_data), version = VALUES(version), updated_at = VALUES(updated_at)`,
      [id, v.name, v.primary, v.accent, v.logo, now, Math.floor(now / 1000)]);
    return { ...v, version: now };
  },

  async remove(agencyId: string): Promise<void> {
    await assertAgency(agencyId);
    await pool.query('DELETE FROM agency_branding WHERE user_id = ?', [Number(agencyId)]);
  },

  /**
   * The look reports for this account should carry: the agency's own account uses its own, a
   * client uses its (first) agency's. Null = the plain Bid Bison look. Never throws.
   */
  async forAccount(userId: string): Promise<Branding | null> {
    try {
      const own = await load(Number(userId));
      if (own) return own;
      for (const agencyId of await userManagementRepository.getAgencyIdsForSeller(userId)) {
        const b = await load(agencyId);
        if (b) return b;
      }
      return null;
    } catch (err) {
      logger.warn(`agency-branding: read failed for user ${userId}: ${(err as Error).message}`);
      return null;
    }
  },
};
