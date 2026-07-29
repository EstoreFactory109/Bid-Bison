import { userManagementRepository } from '../repositories/user-management.repository.js';
import { userRepository } from '../repositories/user.repository.js';
import { rulePresetService } from './rule-preset.service.js';
import { advertisingService } from './advertising.service.js';
import { getTenantPool } from '../lib/tenant-db.js';
import { isAgencyUserType } from '../constants/user-types.js';
import { getMarketplaceById } from '../utils/marketplace.data.js';
import type { MasterRuleInput } from '../types/advertising.types.js';

// Approximate exchange rates from USD (refreshed periodically in code — no live API needed)
const USD_EXCHANGE_RATES: Record<string, number> = {
  USD: 1.00, GBP: 0.79, EUR: 0.92, CAD: 1.36,
  MXN: 17.15, JPY: 149.50, INR: 83.20, AUD: 1.53,
  BRL: 5.00,  AED: 3.67,  SEK: 10.50, PLN: 4.00,
  SAR: 3.75,  TRY: 32.00, SGD: 1.34,
};

function getMarketplaceName(marketplaceId: string): string {
  return getMarketplaceById(marketplaceId)?.sales_channel ?? marketplaceId;
}

function getMarketplaceCurrency(marketplaceId: string): string {
  return getMarketplaceById(marketplaceId)?.currency_code ?? 'USD';
}

function convertBidFromUsd(amountUsd: number, marketplaceId: string): number {
  const currency = getMarketplaceCurrency(marketplaceId);
  const rate = USD_EXCHANGE_RATES[currency] ?? 1;
  const converted = amountUsd * rate;
  return currency === 'JPY' ? Math.round(converted) : Math.round(converted * 100) / 100;
}

function convertSubRuleBids(subRules: any[], marketplaceId: string): any[] {
  return subRules.map((sr) => ({
    ...sr,
    min_bid: sr.min_bid != null ? convertBidFromUsd(Number(sr.min_bid), marketplaceId) : sr.min_bid,
    max_bid: sr.max_bid != null ? convertBidFromUsd(Number(sr.max_bid), marketplaceId) : sr.max_bid,
  }));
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
           WHERE UPPER(state) = 'ENABLED' AND marketplace_id IS NOT NULL AND marketplace_id != ''
         UNION
         SELECT DISTINCT marketplace_id FROM user_credentials
           WHERE credential_type = 'Advertising-API' AND deleted_at IS NULL
             AND marketplace_id IS NOT NULL AND marketplace_id != ''
         UNION
         SELECT DISTINCT marketplace_id FROM user_data_scheduler
           WHERE marketplace_id IS NOT NULL AND marketplace_id != ''`,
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
               WHERE UPPER(state) = 'ENABLED' AND marketplace_id IS NOT NULL AND marketplace_id != ''
             UNION
             SELECT DISTINCT marketplace_id FROM user_credentials
               WHERE credential_type = 'Advertising-API' AND deleted_at IS NULL
                 AND marketplace_id IS NOT NULL AND marketplace_id != ''
             UNION
             SELECT DISTINCT marketplace_id FROM user_data_scheduler
               WHERE marketplace_id IS NOT NULL AND marketplace_id != ''`,
          );
          for (const row of rows as Array<{ marketplace_id: string }>) {
            if (row.marketplace_id) counts.set(row.marketplace_id, (counts.get(row.marketplace_id) ?? 0) + 1);
          }
        } catch {
          // skip clients with no DB or connection issues
        }
      }),
    );

    return Array.from(counts.entries())
      .map(([marketplace_id, client_count]) => ({
        marketplace_id,
        marketplace_name: getMarketplaceName(marketplace_id),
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
      campaign_type: string | string[];
      target_acos: number;
      break_even?: number;
      bid_floor?: number;
      bid_ceiling?: number;
    },
  ): Promise<BroadcastSummary> {
    const clients = await this.getClients(agencyId);
    const applyToAll = input.marketplace_id === 'ALL';
    const campaignTypes = Array.isArray(input.campaign_type) ? input.campaign_type : [input.campaign_type];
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
            for (const campType of campaignTypes) {
              const campaigns = await this.getCampaigns(client.db_name, mktId, campType);
              if (campaigns.length === 0) continue;

              // Dedup: soft-delete any existing AI strategy for this preset+marketplace in client DB.
              // CASE WHEN JSON_VALID guards against non-JSON descriptions (old rows, empty strings)
              // which would cause JSON_EXTRACT to throw. Try-catch ensures this never blocks the apply.
              try {
                const clientPool = getTenantPool(client.db_name);
                await clientPool.execute(
                  `UPDATE master_rule_data
                     SET deleted_at = UNIX_TIMESTAMP(), updated_at = UNIX_TIMESTAMP()
                   WHERE marketplace_id = ?
                     AND rule_mode = 'AI_STRATEGY'
                     AND deleted_at IS NULL
                     AND CASE WHEN JSON_VALID(description) = 1
                               THEN JSON_UNQUOTE(JSON_EXTRACT(description, '$.preset_key'))
                               ELSE NULL
                          END = ?`,
                  [mktId, input.preset_key],
                );
              } catch {
                // best-effort — non-JSON descriptions in old rows; proceed with apply
              }

              const bidFloor   = applyToAll ? convertBidFromUsd(input.bid_floor   ?? 0.2, mktId) : input.bid_floor;
              const bidCeiling = applyToAll ? convertBidFromUsd(input.bid_ceiling ?? 2.5, mktId) : input.bid_ceiling;
              const mktName    = getMarketplaceName(mktId);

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

    // Best-effort: write a template record to the agency's own DB for visibility
    try {
      const agencyUser = await userRepository.findById(agencyId);
      if (agencyUser?.db_name) {
        const pool = getTenantPool(agencyUser.db_name);
        for (const campType of campaignTypes) {
          const meta = {
            ai_strategy: true,
            preset_key: input.preset_key,
            ad_type: campType,
            target_acos: input.target_acos,
            break_even: input.break_even ?? null,
            bid_floor: input.bid_floor ?? 0.2,
            bid_ceiling: input.bid_ceiling ?? 2.5,
          };
          const name = `${input.preset_key} · Broadcast (${campType})`.slice(0, 100);
          // Dedup: soft-delete existing broadcast template with same name
          await pool.execute(
            `UPDATE master_rule_data SET deleted_at = UNIX_TIMESTAMP(), updated_at = UNIX_TIMESTAMP()
             WHERE name = ? AND marketplace_id = 'ALL' AND rule_mode = 'AI_STRATEGY' AND deleted_at IS NULL`,
            [name],
          );
          await pool.execute(
            `INSERT INTO master_rule_data
               (name, description, rule_type, rule_status, rule_mode, marketplace_id, marketplace_name,
                campaign_list, asin_included, schedule_type, created_at, updated_at)
             VALUES (?, ?, 'bid', 'ACTIVE', 'AI_STRATEGY', 'ALL', 'All Marketplaces',
                     '{}', '[]', 'daily', UNIX_TIMESTAMP(), UNIX_TIMESTAMP())`,
            [name, JSON.stringify(meta)],
          );
        }
      }
    } catch {
      // best-effort — don't fail the broadcast
    }

    return { applied, failed, no_campaigns, total: clients.length, results };
  },

  async broadcastRule(
    agencyId: string,
    input: Omit<MasterRuleInput, 'campaign_list'> & { campaign_type: string | string[] },
  ): Promise<BroadcastSummary> {
    const clients = await this.getClients(agencyId);
    // Always apply to ALL marketplaces — agency broadcast is global by design
    const marketplaceMode = 'ALL';
    let applied = 0, failed = 0, no_campaigns = 0;
    const results: BroadcastClientResult[] = [];

    // Normalise campaign_type to an array so we can loop over ad types
    const campaignTypes = Array.isArray(input.campaign_type)
      ? input.campaign_type
      : [input.campaign_type];

    await Promise.allSettled(
      clients.map(async (client) => {
        try {
          const marketplaceIds = await this.getClientMarketplaceIds(client.db_name);

          let totalCampaigns = 0;
          let anyApplied = false;

          for (const mktId of marketplaceIds) {
            for (const campType of campaignTypes) {
              const campaigns = await this.getCampaigns(client.db_name, mktId, campType);
              if (campaigns.length === 0) continue;

              // Dedup: soft-delete any existing rule with the same name for this client/marketplace
              const clientPool = getTenantPool(client.db_name);
              await clientPool.execute(
                `UPDATE master_rule_data SET deleted_at = UNIX_TIMESTAMP(), updated_at = UNIX_TIMESTAMP()
                 WHERE name = ? AND marketplace_id = ?
                   AND rule_mode != 'AI_STRATEGY' AND deleted_at IS NULL`,
                [input.name, mktId],
              );

              const campaign_list = Object.fromEntries(
                campaigns.map((c) => [c.campaign_id, c.campaign_name || c.campaign_id]),
              );
              const { campaign_type: _ct, ...ruleInput } = input;
              const convertedSubRules = Array.isArray(ruleInput.sub_rules)
                ? convertSubRuleBids(ruleInput.sub_rules, mktId)
                : ruleInput.sub_rules;
              await advertisingService.createRule(String(client.id), {
                ...ruleInput,
                sub_rules: convertedSubRules,
                advertising_type: campType as MasterRuleInput['advertising_type'],
                marketplace_id: mktId,
                campaign_list,
              });

              totalCampaigns += campaigns.length;
              anyApplied = true;
            }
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

    // Best-effort: write broadcast template records to agency's own DB for visibility
    try {
      const agencyUser = await userRepository.findById(agencyId);
      if (agencyUser?.db_name) {
        const { campaign_type: _ct, ...ruleInput } = input;
        const agencyPool = getTenantPool(agencyUser.db_name);
        for (const campType of campaignTypes) {
          // Dedup: soft-delete existing template with same name in agency DB
          await agencyPool.execute(
            `UPDATE master_rule_data SET deleted_at = UNIX_TIMESTAMP(), updated_at = UNIX_TIMESTAMP()
             WHERE name = ? AND marketplace_id = 'ALL'
               AND rule_mode != 'AI_STRATEGY' AND deleted_at IS NULL`,
            [input.name],
          );
          await advertisingService.createRule(agencyId, {
            ...ruleInput,
            advertising_type: campType as MasterRuleInput['advertising_type'],
            marketplace_id: 'ALL',
            campaign_list: {},
          });
        }
      }
    } catch {
      // best-effort — don't fail the broadcast
    }

    return { applied, failed, no_campaigns, total: clients.length, results };
  },

  async getAiStrategyClientDetails(agencyId: string, presetKey: string) {
    await this.assertAgency(agencyId);
    const clients = await this.getClients(agencyId);

    const settled = await Promise.allSettled(
      clients.map(async (client) => {
        try {
          const pool = getTenantPool(client.db_name);
          const [rows] = await pool.execute<any[]>(
            `SELECT id, name, rule_status, marketplace_id, marketplace_name, campaign_list
             FROM master_rule_data
             WHERE rule_mode = 'AI_STRATEGY'
               AND deleted_at IS NULL
               AND CASE WHEN JSON_VALID(description) = 1
                         THEN JSON_UNQUOTE(JSON_EXTRACT(description, '$.preset_key'))
                         ELSE NULL
                    END = ?
             ORDER BY id DESC`,
            [presetKey],
          );

          const strategies = (rows as any[]).map((r) => {
            let campaigns: Record<string, string> = {};
            try { campaigns = JSON.parse(r.campaign_list); } catch { /* empty */ }
            return {
              id: r.id,
              name: r.name,
              rule_status: r.rule_status as string,
              marketplace_id: r.marketplace_id as string,
              marketplace_name: (r.marketplace_name as string) || getMarketplaceName(r.marketplace_id ?? ''),
              campaign_count: Object.keys(campaigns).length,
            };
          });

          return {
            clientId: client.id,
            clientName: client.name,
            email: client.email,
            status: strategies.length > 0 ? ('applied' as const) : ('not_applied' as const),
            strategies,
            error: null as string | null,
          };
        } catch (err) {
          return {
            clientId: client.id,
            clientName: client.name,
            email: client.email,
            status: 'error' as const,
            strategies: [] as any[],
            error: err instanceof Error ? err.message : 'Unknown error',
          };
        }
      }),
    );

    return {
      preset_key: presetKey,
      clients: settled
        .filter((r): r is PromiseFulfilledResult<any> => r.status === 'fulfilled')
        .map((r) => r.value),
    };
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
