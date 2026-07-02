import { Router } from 'express';
import { authMiddleware } from '../middleware/auth.middleware.js';
import { getTenantPool } from '../lib/tenant-db.js';
import { userRepository } from '../repositories/user.repository.js';
import type { RowDataPacket } from 'mysql2/promise';

const router = Router();
router.use(authMiddleware);

router.get('/onboarding/status', async (req, res) => {
  try {
    const user = await userRepository.findById(req.user!.id);
    if (!user?.db_name) {
      res.json({ status: true, data: { spConnected: false, adsConnected: false } });
      return;
    }
    const pool = getTenantPool(user.db_name);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT credential_type FROM user_credentials
       WHERE status = 1 AND deleted_at IS NULL`,
    );
    const types = new Set(rows.map((r) => String(r['credential_type'])));
    res.json({
      status: true,
      data: {
        spConnected:  types.has('SP-API'),
        adsConnected: types.has('Advertising-API'),
      },
    });
  } catch {
    res.status(500).json({ status: false, message: 'Failed to check onboarding status' });
  }
});

export default router;
