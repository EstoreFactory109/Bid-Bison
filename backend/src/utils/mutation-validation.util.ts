export interface ValidationResult {
  valid: boolean;
  errors: string[];
}

const MIN_BID = 0.02;
const MAX_BID = 1000;
const MIN_BUDGET = 1;
const MAX_BUDGET = 100000;
const VALID_STATES = new Set(['ENABLED', 'PAUSED', 'ARCHIVED']);
const VALID_MATCH_TYPES = new Set(['EXACT', 'PHRASE', 'BROAD']);
const VALID_NEG_MATCH_TYPES = new Set(['NEGATIVE_EXACT', 'NEGATIVE_PHRASE']);

export function validateCampaignMutation(payload: Record<string, unknown>): ValidationResult {
  const errors: string[] = [];

  if (!payload['campaign_id']) errors.push('campaign_id is required');

  if (payload['bid'] !== undefined) {
    const bid = Number(payload['bid']);
    if (isNaN(bid) || bid < MIN_BID || bid > MAX_BID) {
      errors.push(`bid must be between ${MIN_BID} and ${MAX_BID}`);
    }
  }

  if (payload['budget'] !== undefined) {
    const budget = Number(payload['budget']);
    if (isNaN(budget) || budget < MIN_BUDGET || budget > MAX_BUDGET) {
      errors.push(`budget must be between ${MIN_BUDGET} and ${MAX_BUDGET}`);
    }
  }

  if (payload['state'] !== undefined && !VALID_STATES.has(String(payload['state']))) {
    errors.push(`state must be one of ${[...VALID_STATES].join(', ')}`);
  }

  return { valid: errors.length === 0, errors };
}

export function validateBulkCampaignMutation(items: Record<string, unknown>[]): ValidationResult {
  const errors: string[] = [];

  if (!Array.isArray(items) || items.length === 0) {
    return { valid: false, errors: ['At least one campaign item is required'] };
  }
  if (items.length > 100) errors.push('Bulk update limit is 100 campaigns per request');

  items.forEach((item, i) => {
    const r = validateCampaignMutation(item);
    if (!r.valid) errors.push(...r.errors.map(e => `Item ${i}: ${e}`));
  });

  return { valid: errors.length === 0, errors };
}

export function validateCreateCampaign(payload: Record<string, unknown>): ValidationResult {
  const errors: string[] = [];

  if (!payload['campaign_name']) errors.push('campaign_name is required');
  if (!payload['marketplace_id']) errors.push('marketplace_id is required');

  const budget = Number(payload['budget'] ?? payload['daily_budget']);
  if (isNaN(budget) || budget < MIN_BUDGET) {
    errors.push(`budget must be at least ${MIN_BUDGET}`);
  }

  const validTargetingTypes = new Set(['MANUAL', 'AUTO']);
  if (payload['targeting_type'] && !validTargetingTypes.has(String(payload['targeting_type']))) {
    errors.push('targeting_type must be MANUAL or AUTO');
  }

  return { valid: errors.length === 0, errors };
}

export function validateKeywordMutation(payload: Record<string, unknown>): ValidationResult {
  const errors: string[] = [];

  if (!payload['ad_group_id']) errors.push('ad_group_id is required');
  if (!payload['campaign_id']) errors.push('campaign_id is required');
  if (!payload['keyword_text']) errors.push('keyword_text is required');

  if (payload['bid'] !== undefined) {
    const bid = Number(payload['bid']);
    if (isNaN(bid) || bid < MIN_BID || bid > MAX_BID) {
      errors.push(`bid must be between ${MIN_BID} and ${MAX_BID}`);
    }
  }

  if (payload['match_type'] && !VALID_MATCH_TYPES.has(String(payload['match_type']))) {
    errors.push(`match_type must be one of ${[...VALID_MATCH_TYPES].join(', ')}`);
  }

  return { valid: errors.length === 0, errors };
}

export function validateNegativeKeywordMutation(payload: Record<string, unknown>): ValidationResult {
  const errors: string[] = [];

  if (!payload['campaign_id']) errors.push('campaign_id is required');
  if (!payload['keyword_text']) errors.push('keyword_text is required');
  // Sponsored Brands negatives require the ad group as well as the campaign. Caught here so
  // the seller is told which field is missing, rather than seeing Amazon's generic rejection.
  if (payload['advertising_type'] === 'SPONSORED_BRANDS' && !payload['ad_group_id']) {
    errors.push('ad_group_id is required for a Sponsored Brands negative keyword');
  }

  if (payload['match_type'] && !VALID_NEG_MATCH_TYPES.has(String(payload['match_type']))) {
    errors.push(`match_type must be NEGATIVE_EXACT or NEGATIVE_PHRASE`);
  }

  return { valid: errors.length === 0, errors };
}

export function validateBidUpdate(keywordId: string, bid: number): ValidationResult {
  const errors: string[] = [];
  if (!keywordId) errors.push('keywordId is required');
  if (isNaN(bid) || bid < MIN_BID || bid > MAX_BID) {
    errors.push(`bid must be between ${MIN_BID} and ${MAX_BID}`);
  }
  return { valid: errors.length === 0, errors };
}

export function validateProductTargeting(payload: Record<string, unknown>): ValidationResult {
  const errors: string[] = [];
  if (!payload['campaign_id']) errors.push('campaign_id is required');
  if (!payload['ad_group_id']) errors.push('ad_group_id is required');
  if (!payload['value'] && !payload['category_id'] && !payload['asin']) {
    errors.push('target value (asin or category_id) is required');
  }
  return { valid: errors.length === 0, errors };
}

export function enforceBidBoundaries(bid: number, minBid?: number, maxBid?: number): number {
  const lower = Math.max(minBid ?? MIN_BID, MIN_BID);
  const upper = Math.min(maxBid ?? MAX_BID, MAX_BID);
  return Math.round(Math.min(Math.max(bid, lower), upper) * 100) / 100;
}
