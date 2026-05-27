import type { RowDataPacket } from 'mysql2';
import { getTenantPool } from '../lib/tenant-db.js';
import {
  SELLING_REGIONS,
  getChannelName,
  getCurrencyByMarketplaces,
  getMarketplaceById,
  getMarketplaceNameByChannel,
  getMarketplacesByRegion,
} from '../utils/marketplace.data.js';

export const marketplaceService = {
  async getByCredential(dbName: string, credentialType?: string) {
    const pool = getTenantPool(dbName);

    let sql = `
      SELECT marketplace_id, marketplace
      FROM user_credentials
      WHERE app_type = 'Marketplace'
    `;
    const params: unknown[] = [];

    if (credentialType) {
      sql += ' AND credential_type = ?';
      params.push(credentialType);
    }

    sql += ' GROUP BY marketplace';

    const [rows] = await pool.query<RowDataPacket[]>(sql, params);

    const marketplaceList = (rows as { marketplace_id: string; marketplace: string }[]).map(row => {
      const meta         = getMarketplaceById(row.marketplace_id);
      const salesChannel = getChannelName(row.marketplace_id);
      return {
        marketplace_id:  row.marketplace_id,
        marketplace:     row.marketplace,
        sales_channel:   salesChannel,
        marketplace_name: getMarketplaceNameByChannel(salesChannel ?? ''),
        region:          meta?.region      ?? null,
        region_name:     meta?.region_name ?? null,
        sellercentral_url: meta?.sellercentral_url ?? null,
      };
    });

    return {
      marketplace_list: marketplaceList,
      currency_symbols: getCurrencyByMarketplaces(),
    };
  },

  getByRegion() {
    return Object.entries(SELLING_REGIONS).map(([regionKey, regionInfo]) => ({
      ...regionInfo,
      marketplace_list: getMarketplacesByRegion(regionKey),
    }));
  },
};
