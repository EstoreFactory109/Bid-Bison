import { userManagementRepository } from '../repositories/user-management.repository.js';
import { rulePresetService } from './rule-preset.service.js';
import { advertisingService } from './advertising.service.js';
import { getTenantPool } from '../lib/tenant-db.js';
import { isAgencyUserType } from '../constants/user-types.js';
import type { MasterRuleInput } from '../types/advertising.types.js';

// Common Amazon marketplace IDs → human-readable names
const MARKETPLACE_NAMES: Record<string, string> = {
  ATVPDKIKX0DC: 'Amazon.com (US)',
  A2EUQ1WTGCTBG2: 'Amazon.ca (CA)',
  A1AM78C64UM0Y8: 'Amazon.com.mx (MX)',
  A1F83G8C2ARO7P: 'Amazon.co.uk (UK)',
  A1PA6795UKMFR9: 'Amazon.de (DE)',
  A13V1IB3VIYZZH: 'Amazon.fr (FR)',
  APJ6JRA9NG5V4: 'Amazon.it (IT)',
  A1RKKUPIHCS9HS: 'Amazon.es (ES)',
  A1VC38T7YXB528: 'Amazon.co.jp (JP)',
  A21TJRUUN4KGV: 'Amazon.in (IN)',
  A39IBJ37TRP1C6: 'Amazon.com.au (AU)',
};

const MARKETPLACE_TO_CURRENCY: Record<string, string> = {
  ATVPDKIKX0DC:  'USD',
  A2EUQ1WTGCTBG2:'CAD',
  A1AM78C64UM0Y8:'MXN',
  A1F83G8C2ARO7P:'GBP',
  A1PA6795UKMFR9:'EUR',
  A13V1IB3VIYZZH:'EUR',
  APJ6JRA9NG5V4: 'EUR',
  A1RKKUPIHCS9HS:'EUR',
  A1VC38T7YXB528:'JPY',
  A21TJRUUN4KGV: 'INR',
  A39IBJ37TRP1C6:'AUD',
};

// Approximate exchange rates from USD (refreshed periodically in code — no live API needed)
const USD_EXCHANGE_RATES: Record<string, number> = {
  USD: 1.00, GBP: 0.79, EUR: 0.92, CAD: 1.36,
  MXN: 17.15, JPY: 149.50, INR: 83.20, AUD: 1.53,
};

function convertBidFromUsd(amountUsd: number, marketplaceId: string): number {
  const currency = MARKETPLACE_TO_CURRENCY[marketplaceId] ?? 'USD';
  const rate = USD_EXCHANGE_RATES[currency] ?? 1;
  const converted = amountUsd * rate;
  return currency === 'JPY' ? Math.round(converted) : Math.round(converted * 100) / 100;
}

interface BroadcastClientResult {
  clientId: number;
  clientName: string;
  email: string;
  status: 'applied' | 'failed' | 'no_campaigns';
  campaigns?: number;
  error?: string;
}

export interface BroadcastSummary {
  applied: number;
  failed: number;
  no_campaigns: number;
  total: number;
  results: BroadcastClientResult[];
}

const agencyBroadcastService = {
  async assertAgency(userId: string): Promise<void> {
    const user = await userManagementRepository.findById(userId);
    if (!user || !isAgencyUserType(user.user_type ?? 0)) {
      throw new Error('Forbidden: only agency accounts can use broadcast');
    }
  },

  async getClients(agencyId: string): Promise<Array<{ id: number; name: string; email: string; db_name: string }>> {
    const clientIds = await userManagementRepository.getSellerIdsForAgency(agencyId);
    if (clientIds.length === 0) return [];
    const users = await userManagementRepository.findSellersByIds(clientIds);
    return users
      .filter((u) => u.db_name)
      .map((u) => ({ id: u.id, name: u.name, email: u.email, db_name: u.db_name! }));
  },

  async getCampaigns(
    dbName: string,
    marketplaceId: string,
    campaignType: string,
  ): Promise<Array<{ campaign_id: string; campaign_name: string }>> {
    const pool = getTenantPool(dbName);
    const [rows] = await pool.execute<any[]>(
      `SELECT campaign_id, campaign_name
       FROM all_campaign_list
       WHERE marketplace_id = ? AND ad_type = ? AND UPPER(state) = 'ENABLED'`,
      [marketplaceId, campaignType],
    );
    return (rows as Array<{ campaign_id: string; campaign_name: string }>).filter((r) => r.campaign_id);
  },

  async getClientMarketplaceIds(dbName: string): Promise<string[]> {
    try {
      const pool = getTenantPool(dbName);
      const [rows] = await pool.execute<any[]>(
        `SELECT DISTINCT marketplace_id FROM all_campaign_list
         WHERE UPPER(state) = 'ENABLED' AND marketplace_id IS NOT NULL`,
      );
      return (rows as Array<{ marketplace_id: string }>).map((r) => r.marketplace_id).filter(Boolean);
    } catch {
      return [];
    }
  },

  async getClientMarketplaces(agencyId: string): Promise<Array<{ marketplace_id: string; marketplace_name: string; client_count: number }>> {
    const clients = await this.getClients(agencyId);
    const counts = new Map<string, number>();

    await Promise.allSettled(
      clients.map(async (client) => {
        try {
          const pool = getTenantPool(client.db_name);
          const [rows] = await pool.execute<any[]>(
            `SELECT DISTINCT marketplace_id FROM all_campaign_list
             WHERE UPPER(state) = 'ENABLED' AND marketplace_id IS NOT NULL`,
          );
          for (const row of rows as Array<{ marketplace_id: string }>) {
            if (row.marketplace_id) {
              counts.set(row.marketplace_id, (counts.get(row.marketplace_id) ?? 0) + 1);
            }
          }
        } catch {
          // skip clients with no DB or connection issues
        }
      }),
    );

    return Array.from(counts.entries())
      .map(([marketplace_id, client_count]) => ({
        marketplace_id,
        marketplace_name: MARKETPLACE_NAMES[marketplace_id] ?? marketplace_id,
        client_count,
      }))
      .sort((a, b) => b.client_count - a.client_count);
  },

  async broadcastAiStrategy(
    agencyId: string,
    input: {
      preset_key: string;
      marketplace_id: string; // 'ALL' = every marketplace the client has
      marketplace_name?: string;
      campaign_type: string;
      target_acos: number;
      break_even?: number;
      bid_floor?: number;
      bid_ceiling?: number;
    },
  ): Promise<BroadcastSummary> {
    const clients = await this.getClients(agencyId);
    const applyToAll = input.marketplace_id === 'ALL';
    let applied = 0, failed = 0, no_campaigns = 0;
    const results: BroadcastClientResult[] = [];

    await Promise.allSettled(
      clients.map(async (client) => {
        try {
          const marketplaceIds = applyToAll
            ? await this.getClientMarketplaceIds(client.db_name)
            : [input.marketplace_id];

          let totalCampaigns = 0;
          let anyApplied = false;

          for (const mktId of marketplaceIds) {
            const campaigns = await this.getCampaigns(client.db_name, mktId, input.campaign_type);
            if (campaigns.length === 0) continue;

            const bidFloor   = applyToAll ? convertBidFromUsd(input.bid_floor   ?? 0.2, mktId) : input.bid_floor;
            const bidCeiling = applyToAll ? convertBidFromUsd(input.bid_ceiling ?? 2.5, mktId) : input.bid_ceiling;
            const mktName    = MARKETPLACE_NAMES[mktId] ?? mktId;

            await rulePresetService.bulkApplyPreset(String(client.id), {
              preset_key:       input.preset_key,
              marketplace_id:   mktId,
              marketplace_name: applyToAll ? mktName : (input.marketplace_name ?? mktName),
              campaigns,
              target_acos:      input.target_acos,
              break_even:       input.break_even,
              bid_floor:        bidFloor,
              bid_ceiling:      bidCeiling,
              activate:         true,
              run_now:          false,
            });

            totalCampaigns += campaigns.length;
            anyApplied = true;
          }

          if (anyApplied) {
            applied++;
            results.push({ clientId: client.id, clientName: client.name, email: client.email, status: 'applied', campaigns: totalCampaigns });
          } else {
            no_campaigns++;
            results.push({ clientId: client.id, clientName: client.name, email: client.email, status: 'no_campaigns', campaigns: 0 });
          }
        } catch (err) {
          failed++;
          results.push({
            clientId: client.id,
            clientName: client.name,
            email: client.email,
            status: 'failed',
            error: err instanceof Error ? err.message : 'Unknown error',
          });
        }
      }),
    );

    return { applied, failed, no_campaigns, total: clients.length, results };
  },

  async broadcastRule(
    agencyId: string,
    input: Omit<MasterRuleInput, 'campaign_list'> & { campaign_type: string },
  ): Promise<BroadcastSummary> {
    const clients = await this.getClients(agencyId);
    const applyToAll = input.marketplace_id === 'ALL';
    let applied = 0, failed = 0, no_campaigns = 0;
    const results: BroadcastClientResult[] = [];

    await Promise.allSettled(
      clients.map(async (client) => {
        try {
          const marketplaceIds = applyToAll
            ? await this.getClientMarketplaceIds(client.db_name)
            : [input.marketplace_id];

          let totalCampaigns = 0;
          let anyApplied = false;

          for (const mktId of marketplaceIds) {
            const campaigns = await this.getCampaigns(client.db_name, mktId, input.campaign_type);
            if (campaigns.length === 0) continue;

            const campaign_list = Object.fromEntries(
              campaigns.map((c) => [c.campaign_id, c.campaign_name || c.campaign_id]),
            );
            const { campaign_type: _ct, ...ruleInput } = input;
            await advertisingService.createRule(String(client.id), {
              ...ruleInput,
              marketplace_id: mktId,
              campaign_list,
            });

            totalCampaigns += campaigns.length;
            anyApplied = true;
          }

          if (anyApplied) {
            applied++;
            results.push({ clientId: client.id, clientName: client.name, email: client.email, status: 'applied', campaigns: totalCampaigns });
          } else {
            no_campaigns++;
            results.push({ clientId: client.id, clientName: client.name, email: client.email, status: 'no_campaigns', campaigns: 0 });
          }
        } catch (err) {
          failed++;
          results.push({
            clientId: client.id,
            clientName: client.name,
            email: client.email,
            status: 'failed',
            error: err instanceof Error ? err.message : 'Unknown error',
          });
        }
      }),
    );

    return { applied, failed, no_campaigns, total: clients.length, results };
  },

  async broadcastDayParting(
    agencyId: string,
    input: {
      name: string;
      campaign_type: string;
      marketplace_id: string; // 'ALL' = every marketplace the client has
      days_data: object;
      timing_data: object;
      dayparting_configuration: Array<{ day_name: string; time_value: string; cell_value: number }>;
    },
  ): Promise<BroadcastSummary> {
    const clients = await this.getClients(agencyId);
    const applyToAll = input.marketplace_id === 'ALL';
    let applied = 0, failed = 0, no_campaigns = 0;
    const results: BroadcastClientResult[] = [];

    await Promise.allSettled(
      clients.map(async (client) => {
        try {
          const marketplaceIds = applyToAll
            ? await this.getClientMarketplaceIds(client.db_name)
            : [input.marketplace_id];

          let totalCampaigns = 0;
          let anyApplied = false;

          for (const mktId of marketplaceIds) {
            const campaigns = await this.getCampaigns(client.db_name, mktId, input.campaign_type);
            if (campaigns.length === 0) continue;

            await advertisingService.createDayparting(String(client.id), {
              ...input,
              marketplace_id: mktId,
              campaign_list: campaigns.map((c) => ({
                campaign_id:   c.campaign_id,
                campaign_name: c.campaign_name,
              })),
            });

            totalCampaigns += campaigns.length;
            anyApplied = true;
          }

          if (anyApplied) {
            applied++;
            results.push({ clientId: client.id, clientName: client.name, email: client.email, status: 'applied', campaigns: totalCampaigns });
          } else {
            no_campaigns++;
            results.push({ clientId: client.id, clientName: client.name, email: client.email, status: 'no_campaigns', campaigns: 0 });
          }
        } catch (err) {
          failed++;
          results.push({
            clientId: client.id,
            clientName: client.name,
            email: client.email,
            status: 'failed',
            error: err instanceof Error ? err.message : 'Unknown error',
          });
        }
      }),
    );

    return { applied, failed, no_campaigns, total: clients.length, results };
  },
};

export { agencyBroadcastService };
