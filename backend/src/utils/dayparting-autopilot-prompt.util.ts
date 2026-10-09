/**
 * The AI step of the day-parting autopilot, and its guard. Pure.
 *
 * The model chooses a preset per campaign — nothing else. Grids are computed deterministically
 * from the data (dayparting-profile.util.ts); a preset only says which direction they may move.
 */
import {
  DAYPARTING_PRESETS, DAYPARTING_PRESET_KEYS, isDaypartingPresetKey, type DaypartingPresetKey,
} from '../config/dayparting-presets.js';
import type { AiMessage } from '../types/advertising.types.js';

export interface PromptCampaign {
  campaignId: string;
  campaignName: string;
  acos: number | null;
  clicks: number;
  spend: number;
  sales: number;
  /** 24 values: hour-of-day efficiency vs the campaign average (1.0 = average). */
  hourEfficiency: number[];
}

export interface PresetChoice { campaignId: string; preset: DaypartingPresetKey; reason: string }
export interface DpRejection { code: string; campaignId?: string; detail: string }

export function buildDaypartingMessages(campaigns: PromptCampaign[], targetAcos: number | null): {
  systemPrompt: string;
  messages: AiMessage[];
  jsonSchema: { name: string; schema: Record<string, unknown> };
} {
  const systemPrompt = [
    'You are an Amazon Sponsored Products strategist choosing a day-parting strategy per campaign.',
    'You do NOT set bids or multipliers. A deterministic engine computes hourly multipliers from',
    "each campaign's own data; your choice only limits which direction they may move.",
    '',
    'STRATEGIES (use the exact key):',
    ...DAYPARTING_PRESET_KEYS.map((k) => `- ${k}: ${DAYPARTING_PRESETS[k].description}`),
    '',
    'hourEfficiency[h] is the campaign\'s return in local hour h relative to its own average',
    '(1.3 = 30% better than average, 0.5 = half as good). Values near 1.0 everywhere mean no',
    'real pattern — choose "none". Never choose boost_peaks for a campaign well above target ACoS.',
    'ACoS values are percentages.',
  ].join('\n');

  const user = JSON.stringify({ target_acos: targetAcos, campaigns: campaigns.map((c) => ({
    campaign_id: c.campaignId, name: c.campaignName, acos: c.acos == null ? null : Math.round(c.acos * 10) / 10,
    clicks: c.clicks, spend: Math.round(c.spend * 100) / 100, sales: Math.round(c.sales * 100) / 100,
    hourEfficiency: c.hourEfficiency,
  })) });

  return {
    systemPrompt,
    messages: [{ role: 'user', content: user }],
    jsonSchema: {
      name: 'dayparting_plan',
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['assignments'],
        properties: {
          assignments: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['campaign_id', 'preset', 'reason'],
              properties: {
                campaign_id: { type: 'string' },
                preset: { type: 'string', enum: DAYPARTING_PRESET_KEYS },
                reason: { type: 'string' },
              },
            },
          },
        },
      },
    },
  };
}

/**
 * Validates the model's reply against the campaigns it was shown. Every campaign gets exactly
 * one choice: the model's when valid, otherwise the fallback — with a rejection recorded, so a
 * drifting prompt shows up as a rising rejection rate rather than silently.
 */
export function validateDaypartingChoices(
  raw: unknown,
  campaigns: Array<{ campaignId: string; acos: number | null; fallback: DaypartingPresetKey }>,
  targetAcos: number | null,
): { choices: PresetChoice[]; rejections: DpRejection[]; usable: boolean } {
  const rejections: DpRejection[] = [];
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    try { parsed = JSON.parse(raw); } catch { parsed = null; }
  }
  const list = (parsed as { assignments?: unknown })?.assignments;
  const byId = new Map<string, { preset: unknown; reason: unknown }>();
  if (Array.isArray(list)) {
    for (const a of list as Array<Record<string, unknown>>) {
      const id = String(a?.['campaign_id'] ?? '');
      if (!id) continue;
      if (byId.has(id)) { rejections.push({ code: 'duplicate', campaignId: id, detail: 'campaign assigned twice' }); continue; }
      byId.set(id, { preset: a['preset'], reason: a['reason'] });
    }
  } else {
    rejections.push({ code: 'invalid_json', detail: 'reply had no assignments array' });
  }

  const known = new Set(campaigns.map((c) => c.campaignId));
  for (const id of byId.keys()) {
    if (!known.has(id)) rejections.push({ code: 'unknown_campaign', campaignId: id, detail: 'not in the input' });
  }

  const choices: PresetChoice[] = campaigns.map((c) => {
    const a = byId.get(c.campaignId);
    if (!a) {
      if (Array.isArray(list)) rejections.push({ code: 'missing', campaignId: c.campaignId, detail: 'no assignment — used fallback' });
      return { campaignId: c.campaignId, preset: c.fallback, reason: 'rule-based' };
    }
    if (!isDaypartingPresetKey(a.preset)) {
      rejections.push({ code: 'unknown_preset', campaignId: c.campaignId, detail: `"${String(a.preset)}" — used fallback` });
      return { campaignId: c.campaignId, preset: c.fallback, reason: 'rule-based' };
    }
    if (a.preset === 'boost_peaks' && targetAcos && c.acos != null && c.acos > targetAcos * 1.2) {
      rejections.push({ code: 'contradicts_metrics', campaignId: c.campaignId, detail: `boost_peaks at ACoS ${c.acos.toFixed(1)}% vs target ${targetAcos}% — used fallback` });
      return { campaignId: c.campaignId, preset: c.fallback, reason: 'rule-based' };
    }
    return { campaignId: c.campaignId, preset: a.preset, reason: String(a.reason ?? '').slice(0, 300) };
  });

  return { choices, rejections, usable: Array.isArray(list) };
}
