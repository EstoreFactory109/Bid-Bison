import { describe, expect, it } from 'vitest';
import { extractDuplicateReportId, spReportForbiddenMessage } from '../../utils/amazonErrors';

describe('extractDuplicateReportId — adopting the report Amazon is already building', () => {
  const ID = '1b2c3d4e-aaaa-4bbb-8ccc-0123456789ab';

  it('reads the id from the v3 425 body as axios parses it', () => {
    expect(extractDuplicateReportId({ code: '425', detail: `The Request is a duplicate of : ${ID}` })).toBe(ID);
  });

  it('reads it from a raw string or Buffer body', () => {
    const raw = JSON.stringify({ code: '425', detail: `The Request is a duplicate of : ${ID}` });
    expect(extractDuplicateReportId(raw)).toBe(ID);
    expect(extractDuplicateReportId(Buffer.from(raw))).toBe(ID);
  });

  it('tolerates spacing and casing variants', () => {
    expect(extractDuplicateReportId({ detail: `duplicate of: ${ID.toUpperCase()}` })).toBe(ID.toUpperCase());
    expect(extractDuplicateReportId({ detail: `DUPLICATE of ${ID}.` })).toBe(ID);
  });

  it('falls back to a non-UUID id token after "of :"', () => {
    expect(extractDuplicateReportId({ detail: 'The Request is a duplicate of : ABCDEF123456' }))
      .toBe('ABCDEF123456');
  });

  it('returns null when there is nothing to adopt, so the caller backs off instead', () => {
    expect(extractDuplicateReportId(undefined)).toBeNull();
    expect(extractDuplicateReportId(null)).toBeNull();
    expect(extractDuplicateReportId({ code: '425', detail: 'Too Early' })).toBeNull();
    expect(extractDuplicateReportId({ detail: `request ${ID} failed` })).toBeNull();
  });
});

describe('spReportForbiddenMessage', () => {
  it('names the role and the reconnect step for the Sales & Traffic report', () => {
    const m = spReportForbiddenMessage('GET_SALES_AND_TRAFFIC_REPORT', 403);
    expect(m).toContain('GET_SALES_AND_TRAFFIC_REPORT');
    expect(m).toContain('Brand Analytics');
    expect(m).toMatch(/re-?authorize|reconnect/i);
  });

  it('gives a generic, still actionable message for other report types', () => {
    const m = spReportForbiddenMessage('get_flat_file_all_orders_data_by_order_date_general', 401);
    expect(m).toContain('GET_FLAT_FILE_ALL_ORDERS_DATA_BY_ORDER_DATE_GENERAL');
    expect(m).toContain('(401)');
    expect(m).toMatch(/reconnect/i);
  });
});
