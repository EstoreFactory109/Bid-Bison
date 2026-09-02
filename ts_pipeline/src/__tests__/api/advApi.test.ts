/**
 * Tests for buildAdvReportBody — the request body sent to Amazon's reporting v3
 * endpoint.
 *
 * WHY A CATALOG TEST RATHER THAN SAMPLES
 * The report configuration is DATA: 34 `${adProduct}/${recordType}` entries, each
 * a groupBy, a reportTypeId and an explicit column list. Amazon rejects the whole
 * request with a 400 if any single column name is invalid for the chosen
 * reportTypeId — and the daemon then marks the event failed and retries it for
 * days. So the failure mode of a bad entry is a report that never arrives, for
 * one specific ad type, while everything else keeps working. Exactly the kind of
 * thing that hides in production.
 *
 * THE spKeywords CARVE-OUT
 * `SP_METRICS_NO_RATES` exists because the `spKeywords` reportTypeId — alone
 * among the SP types — rejects `costPerClick` and `clickThroughRate` with
 * "columns includes invalid values". That is a live Amazon quirk discovered the
 * hard way; the test below pins it so a well-meaning "let's use one metric list"
 * refactor cannot undo it.
 *
 * THE SBV TRANSLATION
 * `SPONSORED_BRANDS_VIDEO` is an INTERNAL name. The API only knows
 * `SPONSORED_BRANDS`, so the body must carry the translated value while the
 * config lookup still uses the internal one. Sending the internal name is a 400.
 */

import { describe, expect, it } from 'vitest';
import { buildAdvReportBody } from '../../api/advApi';
import { logEntries } from '../setup';

interface AdvBody {
  name: string;
  startDate: string;
  endDate: string;
  configuration: {
    adProduct: string;
    groupBy: string[];
    columns: string[];
    reportTypeId: string;
    timeUnit: string;
    format: string;
  };
}

const build = (campaignType: string, recordType: string, start = '2026-09-01', end = '2026-09-07') =>
  buildAdvReportBody(campaignType, recordType, start, end) as AdvBody | null;

/**
 * Every (campaign_type, record_type) pair the BACKEND event-seeder actually
 * emits — extracted from `ADV_EVENT_MAP` in
 * backend/src/services/event-seeder.service.ts. This is the authoritative
 * production input set: nothing else ever reaches this function.
 */
const SEEDER_PAIRS: Array<[string, string]> = [
  ['SPONSORED_PRODUCTS', 'campaigns'],
  ['SPONSORED_PRODUCTS', 'keywords'],
  ['SPONSORED_PRODUCTS', 'spSearchTerm'],
  ['SPONSORED_PRODUCTS', 'targets'],
  ['SPONSORED_PRODUCTS', 'product_ads'],
  ['SPONSORED_PRODUCTS', 'asins'],
  ['SPONSORED_PRODUCTS', 'campaignPlacement'],
  ['SPONSORED_BRANDS', 'campaigns'],
  ['SPONSORED_BRANDS', 'keywords'],
  ['SPONSORED_BRANDS', 'sbTargeting'],
  ['SPONSORED_BRANDS', 'sbSearchTerm'],
  ['SPONSORED_BRANDS', 'asins'],
  ['SPONSORED_DISPLAY', 'campaigns'],
  ['SPONSORED_DISPLAY', 'sdAdGroup'],
  ['SPONSORED_DISPLAY', 'sdTargeting'],
  ['SPONSORED_DISPLAY', 'targets'],
  ['SPONSORED_DISPLAY', 'asins'],
  ['SPONSORED_DISPLAY', 'sdPurchasedProduct'],
  ['SPONSORED_TV', 'campaigns'],
  ['SPONSORED_TV', 'targets'],
];

describe('every pair the event-seeder emits resolves to a body', () => {
  // The contract that matters most: a pair the backend schedules but this
  // function cannot build is an event that fails on every tick, forever.
  it.each(SEEDER_PAIRS)('%s / %s builds a body', (campaignType, recordType) => {
    expect(build(campaignType, recordType), `${campaignType}/${recordType}`).not.toBeNull();
  });

  it('covers all 20 seeder pairs — the list is not silently short', () => {
    expect(SEEDER_PAIRS).toHaveLength(20);
    expect(new Set(SEEDER_PAIRS.map((p) => p.join('/'))).size).toBe(20);
  });

  it('none of them logs a "no config" warning', () => {
    for (const [campaignType, recordType] of SEEDER_PAIRS) build(campaignType, recordType);
    expect(logEntries().filter((e) => e['action'] === 'adv_config')).toEqual([]);
  });
});

describe('body shape', () => {
  const body = build('SPONSORED_PRODUCTS', 'campaigns')!;

  it('carries the dates through verbatim', () => {
    expect(body.startDate).toBe('2026-09-01');
    expect(body.endDate).toBe('2026-09-07');
  });

  it('always requests DAILY GZIP_JSON', () => {
    // The downloader gunzips and JSON.parses unconditionally, so a different
    // format here would break it at the other end of the pipeline.
    expect(body.configuration.timeUnit).toBe('DAILY');
    expect(body.configuration.format).toBe('GZIP_JSON');
  });

  it('names the report `<adProduct>-<recordType>-<YYYYMMDD>`', () => {
    expect(body.name).toBe('SPONSORED_PRODUCTS-campaigns-20260901');
  });

  it('strips the hyphens from the date in the NAME but not in the date fields', () => {
    expect(body.name).toContain('20260901');
    expect(body.startDate).toBe('2026-09-01');
  });

  it('truncates a full ISO timestamp to 8 digits in the name', () => {
    // `startDate.replace(/-/g,'').substring(0,8)` — an ISO string with a time
    // component would otherwise leak into the report name.
    const iso = build('SPONSORED_PRODUCTS', 'campaigns', '2026-09-01T00:00:00Z')!;
    expect(iso.name).toBe('SPONSORED_PRODUCTS-campaigns-20260901');
  });

  it('every body has a non-empty groupBy, reportTypeId and columns', () => {
    for (const [campaignType, recordType] of SEEDER_PAIRS) {
      const b = build(campaignType, recordType)!;
      const label = `${campaignType}/${recordType}`;
      expect(b.configuration.groupBy.length, label).toBeGreaterThan(0);
      expect(b.configuration.reportTypeId.length, label).toBeGreaterThan(0);
      expect(b.configuration.columns.length, label).toBeGreaterThan(0);
    }
  });

  it('no column list contains a duplicate', () => {
    // A duplicated column is a 400 from Amazon, and easy to introduce when a
    // config spreads SP_DIMS and then names a dimension again explicitly.
    for (const [campaignType, recordType] of SEEDER_PAIRS) {
      const cols = build(campaignType, recordType)!.configuration.columns;
      const label = `${campaignType}/${recordType}`;
      expect(new Set(cols).size, `${label}: ${cols.filter((c, i) => cols.indexOf(c) !== i)}`).toBe(
        cols.length,
      );
    }
  });

  it('every column list includes `date`, since timeUnit is DAILY', () => {
    // Without the date column a DAILY report cannot be attributed to a day, and
    // the saver's report_date would be null for every row.
    for (const [campaignType, recordType] of SEEDER_PAIRS) {
      expect(
        build(campaignType, recordType)!.configuration.columns,
        `${campaignType}/${recordType}`,
      ).toContain('date');
    }
  });

  it('every column name is camelCase — Amazon rejects snake_case', () => {
    for (const [campaignType, recordType] of SEEDER_PAIRS) {
      for (const col of build(campaignType, recordType)!.configuration.columns) {
        expect(col, `${campaignType}/${recordType} → ${col}`).toMatch(/^[a-z][A-Za-z0-9]*$/);
      }
    }
  });
});

describe('ad-product normalisation', () => {
  it('accepts both the camelCase and SCREAMING_SNAKE spellings', () => {
    // The seeder emits SCREAMING_SNAKE; older rows and the legacy Python lambda
    // used camelCase. Both must resolve to the same body.
    const pairs: Array<[string, string]> = [
      ['sponsoredProducts', 'SPONSORED_PRODUCTS'],
      ['sponsoredBrands', 'SPONSORED_BRANDS'],
      ['sponsoredDisplay', 'SPONSORED_DISPLAY'],
    ];
    for (const [camel, screaming] of pairs) {
      expect(build(camel, 'campaigns')).toEqual(build(screaming, 'campaigns'));
    }
  });

  it('maps all three Sponsored TV spellings to the same body', () => {
    const a = build('SPONSORED_TV', 'campaigns');
    expect(build('sponsoredTelevision', 'campaigns')).toEqual(a);
    expect(build('SPONSORED_TELEVISION', 'campaigns')).toEqual(a);
  });

  it('SBV sends adProduct SPONSORED_BRANDS — the internal name is not an API value', () => {
    // The translation. `SPONSORED_BRANDS_VIDEO` selects the SBV column list
    // (video metrics) but the body must claim SPONSORED_BRANDS or Amazon 400s.
    const body = build('SPONSORED_BRANDS_VIDEO', 'campaigns')!;
    expect(body.configuration.adProduct).toBe('SPONSORED_BRANDS');
    expect(body.name.startsWith('SPONSORED_BRANDS-')).toBe(true);
    expect(body.name).not.toContain('VIDEO');
  });

  it('SBV still selects the VIDEO column list, not the plain SB one', () => {
    // Both halves of the translation have to hold: translated adProduct, but the
    // SBV-specific columns.
    const sbv = build('SPONSORED_BRANDS_VIDEO', 'campaigns')!;
    const sb = build('SPONSORED_BRANDS', 'campaigns')!;

    expect(sbv.configuration.columns).toContain('videoCompleteViews');
    expect(sbv.configuration.columns).toContain('video5SecondViewRate');
    expect(sb.configuration.columns).not.toContain('videoCompleteViews');
  });

  it('accepts the camelCase SBV spelling too', () => {
    expect(build('sponsoredBrandsVideo', 'campaigns')).toEqual(
      build('SPONSORED_BRANDS_VIDEO', 'campaigns'),
    );
  });

  it('returns null for an unknown ad product, WITHOUT logging', () => {
    // The early return happens before the config lookup, so there is no warn —
    // an unknown campaign_type is a caller error, not a missing config.
    expect(build('SPONSORED_AUDIO', 'campaigns')).toBeNull();
    expect(build('', 'campaigns')).toBeNull();
    expect(logEntries()).toEqual([]);
  });

  it('is case-SENSITIVE — a lowercase ad product does not resolve', () => {
    expect(build('sponsored_products', 'campaigns')).toBeNull();
    expect(build('SPONSOREDPRODUCTS', 'campaigns')).toBeNull();
  });
});

describe('unknown record types', () => {
  it('returns null and LOGS a warning naming the key', () => {
    // A known ad product with an unknown record type IS a missing config, so it
    // warns — that is the signal an operator needs when one report type stops
    // arriving while the rest keep working.
    expect(build('SPONSORED_PRODUCTS', 'notARealReport')).toBeNull();

    const warns = logEntries().filter((e) => e['action'] === 'adv_config');
    expect(warns).toHaveLength(1);
    expect(warns[0]!['key']).toBe('SPONSORED_PRODUCTS/notARealReport');
  });

  it('is case-sensitive about the record type', () => {
    expect(build('SPONSORED_PRODUCTS', 'Campaigns')).toBeNull();
    expect(build('SPONSORED_PRODUCTS', 'CAMPAIGNS')).toBeNull();
  });

  it('returns null for an empty record type', () => {
    expect(build('SPONSORED_PRODUCTS', '')).toBeNull();
  });

  it('does not cross ad products — an SD record type under SP does not resolve', () => {
    // The key is `${adProduct}/${recordType}`, so config is scoped per product.
    // Without that scoping an SD-only report could be requested with SP columns.
    expect(build('SPONSORED_PRODUCTS', 'sdTargeting')).toBeNull();
    expect(build('SPONSORED_DISPLAY', 'spSearchTerm')).toBeNull();
  });
});

describe('the spKeywords carve-out', () => {
  it('OMITS costPerClick and clickThroughRate for SP keywords', () => {
    // Amazon rejects these two for the spKeywords reportTypeId alone, with
    // "columns includes invalid values" — a 400 for the whole report. Pinned so
    // a "unify the metric lists" refactor cannot silently reintroduce them.
    const cols = build('SPONSORED_PRODUCTS', 'keywords')!.configuration.columns;
    expect(cols).not.toContain('costPerClick');
    expect(cols).not.toContain('clickThroughRate');
  });

  it('KEEPS them for every other SP report type', () => {
    // The carve-out must be surgical. Dropping them everywhere would lose two
    // real metrics from six other reports.
    for (const recordType of ['campaigns', 'spSearchTerm', 'targets', 'product_ads', 'asins']) {
      const cols = build('SPONSORED_PRODUCTS', recordType)!.configuration.columns;
      expect(cols, recordType).toContain('costPerClick');
      expect(cols, recordType).toContain('clickThroughRate');
    }
  });

  it('still carries the rest of the SP metric set', () => {
    // Only those two are removed — the keywords report must keep sales, spend
    // and the attribution windows the rule engine reads.
    const cols = build('SPONSORED_PRODUCTS', 'keywords')!.configuration.columns;
    for (const metric of ['impressions', 'clicks', 'cost', 'sales7d', 'purchases7d', 'unitsSoldClicks7d']) {
      expect(cols, metric).toContain(metric);
    }
  });

  it('uses the spKeywords reportTypeId', () => {
    expect(build('SPONSORED_PRODUCTS', 'keywords')!.configuration.reportTypeId).toBe('spKeywords');
  });
});

describe('record-type aliases resolve to identical configs', () => {
  // Several record types are aliases kept for older rows. An alias that drifted
  // from its canonical form would fetch a different column set into the same
  // table, leaving some columns null for some days and not others.
  it.each([
    ['SPONSORED_PRODUCTS', 'spCampaigns', 'campaigns'],
    ['SPONSORED_PRODUCTS', 'spSearchTerm', 'search_term'],
    ['SPONSORED_PRODUCTS', 'spTargeting', 'targets'],
    ['SPONSORED_PRODUCTS', 'spAdvertisedProduct', 'product_ads'],
    ['SPONSORED_PRODUCTS', 'product_ads', 'asins'],
    ['SPONSORED_BRANDS', 'sbCampaigns', 'campaigns'],
    ['SPONSORED_BRANDS', 'sbAdGroup', 'asins'],
    ['SPONSORED_BRANDS', 'sbSearchTerm', 'search_term'],
  ])('%s: %s and %s share one configuration', (product, a, b) => {
    // The CONFIGURATION must match — same reportTypeId, groupBy and columns, so
    // both aliases fetch the same shape into the same table.
    expect(build(product, a)!.configuration).toEqual(build(product, b)!.configuration);
  });

  it('an alias DOES change the report name, which is expected', () => {
    // `name` is `${adProduct}-${recordType}-${date}`, so it embeds the alias
    // string verbatim. Only a human-facing label in the Amazon console — the
    // configuration is what determines the data.
    expect(build('SPONSORED_PRODUCTS', 'spCampaigns')!.name).toBe(
      'SPONSORED_PRODUCTS-spCampaigns-20260901',
    );
    expect(build('SPONSORED_PRODUCTS', 'campaigns')!.name).toBe(
      'SPONSORED_PRODUCTS-campaigns-20260901',
    );
  });

  it('SD sdTargeting and targets are DELIBERATELY different', () => {
    // Documented in the saver: sdTargeting carries the rich v3 columns the SD
    // rule engine reads and lands in sd_targeting_report, while the minimal
    // `targets` variant feeds report-export from sd_targets_report. Collapsing
    // them would break one of the two consumers.
    const rich = build('SPONSORED_DISPLAY', 'sdTargeting')!;
    const minimal = build('SPONSORED_DISPLAY', 'targets')!;

    expect(rich.configuration.columns.length).toBeGreaterThan(minimal.configuration.columns.length);
    expect(rich.configuration.columns).toContain('adKeywordStatus');
    expect(rich.configuration.columns).toContain('detailPageViews');
    expect(minimal.configuration.columns).not.toContain('adKeywordStatus');
  });

  it('TV stCampaigns and campaigns are DELIBERATELY different, and only one is used', () => {
    // Not aliases: `stCampaigns` carries the full click/view attribution split
    // (newToBrandPurchasesClicks/Views, newToBrandSalesClicks/Views,
    // unitsSoldViews) while `campaigns` is a reduced projection.
    //
    // The event-seeder emits `SPONSORED_TV/campaigns` — the REDUCED one — so the
    // richer `stCampaigns` config is currently dead. Worth knowing before
    // anyone wonders why TV lacks the view-attributed columns.
    const rich = build('SPONSORED_TELEVISION', 'stCampaigns')!;
    const reduced = build('SPONSORED_TELEVISION', 'campaigns')!;

    expect(rich.configuration.columns.length).toBeGreaterThan(reduced.configuration.columns.length);
    for (const col of [
      'newToBrandPurchasesClicks',
      'newToBrandPurchasesViews',
      'newToBrandSalesClicks',
      'newToBrandSalesViews',
      'unitsSoldViews',
    ]) {
      expect(rich.configuration.columns, `rich should have ${col}`).toContain(col);
      expect(reduced.configuration.columns, `reduced should NOT have ${col}`).not.toContain(col);
    }

    // Both still share the reportTypeId, so they land in the same table.
    expect(rich.configuration.reportTypeId).toBe(reduced.configuration.reportTypeId);
  });

  it('SD sdAdvertisedProduct and asins are DELIBERATELY different', () => {
    // `asins` is a deliberately minimal projection.
    const full = build('SPONSORED_DISPLAY', 'sdAdvertisedProduct')!;
    const minimal = build('SPONSORED_DISPLAY', 'asins')!;
    expect(full.configuration.columns.length).toBeGreaterThan(minimal.configuration.columns.length);
  });
});

describe('groupBy values', () => {
  it('uses the documented groupBy per report family', () => {
    // groupBy is what determines the row granularity Amazon returns. A wrong
    // value yields rows the saver's delete-keys cannot uniquely address, so a
    // re-run duplicates instead of replacing.
    expect(build('SPONSORED_PRODUCTS', 'campaigns')!.configuration.groupBy).toEqual(['campaign']);
    expect(build('SPONSORED_PRODUCTS', 'keywords')!.configuration.groupBy).toEqual(['adGroup']);
    expect(build('SPONSORED_PRODUCTS', 'spSearchTerm')!.configuration.groupBy).toEqual(['searchTerm']);
    expect(build('SPONSORED_PRODUCTS', 'targets')!.configuration.groupBy).toEqual(['targeting']);
    expect(build('SPONSORED_PRODUCTS', 'asins')!.configuration.groupBy).toEqual(['advertiser']);
    expect(build('SPONSORED_DISPLAY', 'sdPurchasedProduct')!.configuration.groupBy).toEqual(['asin']);
  });

  it('SB campaign placement groups by TWO dimensions', () => {
    expect(build('SPONSORED_BRANDS', 'sbCampaignPlacement')!.configuration.groupBy).toEqual([
      'campaign',
      'placement',
    ]);
  });

  it('every groupBy value is camelCase', () => {
    for (const [campaignType, recordType] of SEEDER_PAIRS) {
      for (const g of build(campaignType, recordType)!.configuration.groupBy) {
        expect(g, `${campaignType}/${recordType} → ${g}`).toMatch(/^[a-z][A-Za-z0-9]*$/);
      }
    }
  });
});

describe('determinism and isolation', () => {
  it('is deterministic for the same inputs', () => {
    expect(build('SPONSORED_PRODUCTS', 'campaigns')).toEqual(
      build('SPONSORED_PRODUCTS', 'campaigns'),
    );
  });

  it('GAP: the column array is SHARED module state — mutating it poisons every later call', () => {
    // `REPORT_CONFIGS` is a module-level const, so its `columns:[...SP_DIMS,...]`
    // spreads evaluate ONCE at import. Every call for a given key then hands the
    // caller the same array reference, and a caller that pushes to it corrupts
    // the config for the rest of the process lifetime — every subsequent report
    // of that type would request the injected column and Amazon would 400 the
    // whole thing.
    //
    // Not reachable today: nothing between here and `createAdvReport` touches
    // `columns`. Pinned so the constraint is written down, and because the
    // sibling `getTableConfig` in savers/advSaver builds its config object
    // INSIDE the function and therefore does NOT share — the two files differ.
    //
    // The fix, if a mutating caller ever appears, is to return
    // `columns: [...config.columns]`.
    const first = build('SPONSORED_PRODUCTS', 'campaigns')!;
    const originalLength = first.configuration.columns.length;
    first.configuration.columns.push('injectedColumn');

    try {
      expect(build('SPONSORED_PRODUCTS', 'campaigns')!.configuration.columns).toContain(
        'injectedColumn',
      );
    } finally {
      // Undo it, or every later test in this file sees the poisoned config.
      first.configuration.columns.length = originalLength;
    }

    expect(build('SPONSORED_PRODUCTS', 'campaigns')!.configuration.columns).not.toContain(
      'injectedColumn',
    );
  });

  it('a single-day range is accepted', () => {
    const body = build('SPONSORED_PRODUCTS', 'campaigns', '2026-09-01', '2026-09-01')!;
    expect(body.startDate).toBe(body.endDate);
  });

  it('does NOT validate the date range — an inverted range is passed through', () => {
    // Nothing here checks ordering; Amazon rejects it. Pinned so nobody assumes
    // this function guards it.
    const body = build('SPONSORED_PRODUCTS', 'campaigns', '2026-09-30', '2026-09-01')!;
    expect(body.startDate).toBe('2026-09-30');
    expect(body.endDate).toBe('2026-09-01');
  });

  it('is JSON-serialisable, since it goes straight into an HTTP body', () => {
    for (const [campaignType, recordType] of SEEDER_PAIRS) {
      expect(() => JSON.stringify(build(campaignType, recordType))).not.toThrow();
    }
  });
});
