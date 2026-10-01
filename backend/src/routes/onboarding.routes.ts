import { Router } from 'express';
import { authMiddleware } from '../middleware/auth.middleware.js';
import { getTenantPool } from '../lib/tenant-db.js';
import { userRepository } from '../repositories/user.repository.js';
import { MARKETPLACE_LIST } from '../utils/marketplace.data.js';
import type { RowDataPacket } from 'mysql2/promise';

const router = Router();
router.use(authMiddleware);

/**
 * The marketplace the seller connected SP-API for — the earliest live SP-API
 * credential. The onboarding wizard keeps its chosen marketplace in
 * localStorage, which login wipes; without this, a seller who connected SP-API
 * and came back through the login page resumed at the Ads step with no
 * marketplace, so no ad profile ever matched and "Reconnect" looped forever.
 */
export function resolveSpMarketplace(
  rows: Array<Record<string, unknown>>,
): { id: string; name: string } | null {
  const sp = rows.find((r) => String(r['credential_type']) === 'SP-API' && r['marketplace_id']);
  if (!sp) return null;
  const id = String(sp['marketplace_id']);
  const name =
    (sp['marketplace'] ? String(sp['marketplace']) : '') ||
    MARKETPLACE_LIST.find((m) => m.id === id)?.name ||
    id;
  return { id, name };
}

router.get('/onboarding/status', async (req, res) => {
  try {
    const user = await userRepository.findById(req.user!.id);
    if (!user?.db_name) {
      res.json({ status: true, data: { spConnected: false, adsConnected: false, spMarketplace: null } });
      return;
    }
    const pool = getTenantPool(user.db_name);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT credential_type, marketplace_id, marketplace FROM user_credentials
       WHERE status = 1 AND deleted_at IS NULL
       ORDER BY id ASC`,
    );
    const types = new Set(rows.map((r) => String(r['credential_type'])));
    res.json({
      status: true,
      data: {
        spConnected:   types.has('SP-API'),
        adsConnected:  types.has('Advertising-API'),
        spMarketplace: resolveSpMarketplace(rows),
      },
    });
  } catch {
    res.status(500).json({ status: false, message: 'Failed to check onboarding status' });
  }
});

export default router;
