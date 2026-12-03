import { describe, expect, it } from 'vitest';
import { appRoles, reportAccessIssues, tokenFingerprint } from '../../utils/sp-report-access.util.js';

const row = (token: string, fp: string, role: string | null = 'Brand Analytics', report = 'GET_BRAND_ANALYTICS_SEARCH_TERMS_REPORT') => ({
  marketplace: 'United Kingdom', marketplace_id: 'A1F83G8C2ARO7P',
  credential_details: JSON.stringify({ refresh_token: token }),
  report_access_denied: JSON.stringify({ [report]: { status: 403, role, first_denied_at: 1760000000, token_fp: fp } }),
});

describe('reportAccessIssues', () => {
  it('says it is on our side until the app has the role', () => {
    const out = reportAccessIssues([row('t1', tokenFingerprint('t1'))], appRoles(''));
    expect(out).toEqual([expect.objectContaining({ report: 'brand analytics search terms', role: 'Brand Analytics', action: 'ours', since: 1760000000 })]);
  });

  it('asks the seller to reconnect once the app has the role', () => {
    const out = reportAccessIssues([row('t1', tokenFingerprint('t1'))], appRoles('Brand Analytics, Product Listing'));
    expect(out[0].action).toBe('reconnect');
  });

  it('drops a refusal recorded against an older token (already reconnected)', () => {
    expect(reportAccessIssues([row('new-token', tokenFingerprint('old-token'))], appRoles('brand analytics'))).toEqual([]);
  });

  it('says nothing about a report Bid Bison no longer fetches (Sales and Traffic, Dec 2026)', () => {
    expect(reportAccessIssues([row('t1', tokenFingerprint('t1'), 'Brand Analytics', 'GET_SALES_AND_TRAFFIC_REPORT')], appRoles(''))).toEqual([]);
  });

  it('ignores empty or unreadable values', () => {
    expect(reportAccessIssues([{ report_access_denied: 'nope' }, { report_access_denied: null }])).toEqual([]);
  });
});
