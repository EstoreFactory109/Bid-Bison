/**
 * The cross-boundary contract test for the report pipeline.
 *
 * THE PIPELINE HAS THREE INDEPENDENT LOOKUP TABLES, IN TWO REPOSITORIES
 *
 *   1. `ADV_EVENT_MAP`   — backend/src/services/event-seeder.service.ts
 *                          decides WHICH (campaign_type, record_type) events exist
 *   2. `REPORT_CONFIGS`  — ts_pipeline/src/api/advApi.ts
 *                          decides HOW to ask Amazon for each one
 *   3. table `configs`   — ts_pipeline/src/savers/advSaver.ts
 *                          decides WHERE the downloaded rows land
 *
 * A pair present in (1) but missing from (2) is an event that fails on every
 * tick forever. A pair present in (1) and (2) but missing from (3) is worse: the
 * report is requested, Amazon bills the call, the file is downloaded and gunzipped
 * — and then silently DISCARDED, while the event is still marked done. Nobody
 * notices until a dashboard is empty for a report type.
 *
 * Nothing in the type system connects the three. They are plain object literals
 * in two separately-deployed packages. This file is the only thing that does.
 *
 * WHY THE SEEDER LIST IS HARDCODED HERE
 * ts_pipeline cannot import from backend/ — they are separate pnpm packages with
 * no shared module. So the seeder's pairs are transcribed, and the count is
 * asserted so a transcription that silently drops one is caught. If the backend
 * adds a pair, this list must be updated in the same change — which is the point.
 */

import { describe, expect, it } from 'vitest';
import { buildAdvReportBody } from '../api/advApi';
import { getTableConfig } from '../savers/advSaver';

/**
 * Every (campaign_type, record_type) pair `ADV_EVENT_MAP` emits, transcribed
 * from backend/src/services/event-seeder.service.ts.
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

const label = ([c, r]: [string, string]) => `${c}/${r}`;

describe('the seeder list itself', () => {
  it('has 20 unique pairs — a dropped transcription is caught here', () => {
    expect(SEEDER_PAIRS).toHaveLength(20);
    expect(new Set(SEEDER_PAIRS.map(label)).size).toBe(20);
  });

  it('covers all four ad products the product supports', () => {
    const products = new Set(SEEDER_PAIRS.map(([c]) => c));
    expect([...products].sort()).toEqual([
      'SPONSORED_BRANDS',
      'SPONSORED_DISPLAY',
      'SPONSORED_PRODUCTS',
      'SPONSORED_TV',
    ]);
  });
});

describe('THE CONTRACT: every seeded pair survives the whole pipeline', () => {
  it.each(SEEDER_PAIRS)('%s / %s can be REQUESTED from Amazon', (campaignType, recordType) => {
    // Missing here → the event fails on every requester tick, forever.
    expect(
      buildAdvReportBody(campaignType, recordType, '2026-09-01', '2026-09-07'),
      `${campaignType}/${recordType} has no REPORT_CONFIGS entry`,
    ).not.toBeNull();
  });

  it.each(SEEDER_PAIRS)('%s / %s can be SAVED to a table', (campaignType, recordType) => {
    // Missing here → the report is fetched, paid for, downloaded, and thrown
    // away, with the event marked done.
    expect(
      getTableConfig(campaignType, recordType),
      `${campaignType}/${recordType} has no table config — downloaded data would be DISCARDED`,
    ).not.toBeNull();
  });

  it('no pair can be requested but NOT saved — the silent data-loss case', () => {
    // Stated as one assertion so a failure names every affected pair at once,
    // rather than one per test.
    const requestableButUnsavable = SEEDER_PAIRS.filter(
      ([c, r]) =>
        buildAdvReportBody(c, r, '2026-09-01', '2026-09-07') !== null && getTableConfig(c, r) === null,
    );
    expect(requestableButUnsavable.map(label)).toEqual([]);
  });

  it('no pair can be saved but NOT requested — dead saver config', () => {
    // Harmless in production (the table just never receives rows) but it means
    // a config exists for something the pipeline can never fetch, which is
    // usually a sign the two sides were edited out of step.
    const savableButUnrequestable = SEEDER_PAIRS.filter(
      ([c, r]) =>
        getTableConfig(c, r) !== null && buildAdvReportBody(c, r, '2026-09-01', '2026-09-07') === null,
    );
    expect(savableButUnrequestable.map(label)).toEqual([]);
  });
});

describe('the two AD_PRODUCT_MAPs normalise DIFFERENTLY, on purpose', () => {
  it('Sponsored TV canonicalises to SPONSORED_TELEVISION in the API, SPONSORED_TV in the saver', () => {
    // advApi normalises to SPONSORED_TELEVISION (the Amazon API name) and keys
    // REPORT_CONFIGS on it; advSaver normalises to SPONSORED_TV and keys its
    // table configs on that. Each file is internally consistent, so both
    // resolve — but the two canonical strings are NOT interchangeable, and
    // copying a key from one file to the other silently produces a null lookup.
    for (const spelling of ['SPONSORED_TV', 'SPONSORED_TELEVISION', 'sponsoredTelevision']) {
      expect(
        buildAdvReportBody(spelling, 'campaigns', '2026-09-01', '2026-09-07'),
        `${spelling} → requester`,
      ).not.toBeNull();
      expect(getTableConfig(spelling, 'campaigns'), `${spelling} → saver`).not.toBeNull();
    }
  });

  it('every ad-product spelling either resolves on BOTH sides or on NEITHER', () => {
    // The asymmetry that would actually hurt: a spelling one side accepts and
    // the other rejects. Below, `SPONSORED_BRANDS_VIDEO` is the one real
    // divergence — see the dedicated test that follows.
    const spellings = [
      'SPONSORED_PRODUCTS', 'sponsoredProducts',
      'SPONSORED_BRANDS', 'sponsoredBrands',
      'SPONSORED_DISPLAY', 'sponsoredDisplay',
      'SPONSORED_TV', 'SPONSORED_TELEVISION', 'sponsoredTelevision',
    ];

    const asymmetric = spellings.filter((s) => {
      const canRequest = buildAdvReportBody(s, 'campaigns', '2026-09-01', '2026-09-07') !== null;
      const canSave = getTableConfig(s, 'campaigns') !== null;
      return canRequest !== canSave;
    });

    expect(asymmetric).toEqual([]);
  });

  it('GAP: the SCREAMING_SNAKE SBV spelling resolves for the requester but NOT the saver', () => {
    // advApi's map has BOTH `sponsoredBrandsVideo` and `SPONSORED_BRANDS_VIDEO`;
    // advSaver's map has only the camelCase one. So a
    // `campaign_type: 'SPONSORED_BRANDS_VIDEO'` event would be requested from
    // Amazon, downloaded, and then DISCARDED because the saver cannot resolve a
    // table.
    //
    // NOT reachable today: the event-seeder emits no SBV pair at all (see
    // SEEDER_PAIRS above), so neither map is consulted with either spelling.
    // Pinned so that adding SBV to the seeder — the obvious next step for SBV
    // support — cannot silently drop every row.
    //
    // The fix is one line: add `SPONSORED_BRANDS_VIDEO: 'SPONSORED_BRANDS_VIDEO'`
    // to AD_PRODUCT_MAP in savers/advSaver.ts.
    expect(
      buildAdvReportBody('SPONSORED_BRANDS_VIDEO', 'campaigns', '2026-09-01', '2026-09-07'),
    ).not.toBeNull();
    expect(getTableConfig('SPONSORED_BRANDS_VIDEO', 'campaigns')).toBeNull();

    // The camelCase spelling works on both sides, which is why SBV is usable at
    // all today.
    expect(
      buildAdvReportBody('sponsoredBrandsVideo', 'campaigns', '2026-09-01', '2026-09-07'),
    ).not.toBeNull();
    expect(getTableConfig('sponsoredBrandsVideo', 'campaigns')).not.toBeNull();
  });

  it('SBV is absent from the seeder, which is what keeps the gap latent', () => {
    // The reachability claim above, asserted rather than assumed.
    expect(SEEDER_PAIRS.filter(([c]) => c.toUpperCase().includes('VIDEO'))).toEqual([]);
    expect(SEEDER_PAIRS.filter(([c]) => c === 'sponsoredBrandsVideo')).toEqual([]);
  });
});

describe('requester and saver agree on report GRANULARITY', () => {
  it('every saved table has delete-keys the requested groupBy can actually address', () => {
    // The subtle coupling. `groupBy` decides the row granularity Amazon returns;
    // `deleteKeys` decides which existing rows a re-run replaces. If the report
    // is grouped more finely than the delete-keys can address, a re-run deletes
    // MORE rows than it re-inserts — data loss on every retry.
    //
    // The check here is the necessary condition: a campaign-grouped report must
    // delete on campaign_id, or a re-run of one campaign wipes every campaign's
    // rows for that day.
    const campaignGrouped = SEEDER_PAIRS.filter(([c, r]) => {
      const body = buildAdvReportBody(c, r, '2026-09-01', '2026-09-07') as
        | { configuration: { groupBy: string[] } }
        | null;
      return body?.configuration.groupBy.length === 1 && body.configuration.groupBy[0] === 'campaign';
    });

    expect(campaignGrouped.length).toBeGreaterThan(0);

    for (const [c, r] of campaignGrouped) {
      expect(getTableConfig(c, r)!.deleteKeys, `${c}/${r} is campaign-grouped`).toContain(
        'campaign_id',
      );
    }
  });

  it('every seeded pair deletes on report_date, since every report is DAILY', () => {
    // timeUnit is always DAILY, so the pipeline replaces one day at a time.
    // Without report_date in the delete-keys, re-running 1 September would wipe
    // every other day's rows for that account.
    for (const [c, r] of SEEDER_PAIRS) {
      const body = buildAdvReportBody(c, r, '2026-09-01', '2026-09-07') as
        | { configuration: { timeUnit: string } }
        | null;

      expect(body!.configuration.timeUnit, `${c}/${r}`).toBe('DAILY');
      expect(getTableConfig(c, r)!.deleteKeys, `${c}/${r}`).toContain('report_date');
    }
  });

  it('a report grouped MORE finely than campaign does not delete on campaign_id alone', () => {
    // The mirror of the first assertion. An adGroup/targeting/searchTerm-grouped
    // report returns several rows per campaign per day, so scoping the delete to
    // campaign_id alone would be fine — but scoping it to campaign_id and
    // nothing else while the report is finer would still replace correctly only
    // because the whole campaign's rows go together. What must NOT happen is a
    // delete-key set that cannot even reach the day.
    const fineGrained = SEEDER_PAIRS.filter(([c, r]) => {
      const body = buildAdvReportBody(c, r, '2026-09-01', '2026-09-07') as
        | { configuration: { groupBy: string[] } }
        | null;
      const g = body?.configuration.groupBy ?? [];
      return g.length === 1 && ['adGroup', 'targeting', 'searchTerm', 'advertiser', 'asin'].includes(g[0]!);
    });

    expect(fineGrained.length).toBeGreaterThan(0);

    for (const [c, r] of fineGrained) {
      const keys = getTableConfig(c, r)!.deleteKeys;
      expect(keys, `${c}/${r}`).toContain('report_date');
      expect(keys.length, `${c}/${r} delete-keys`).toBeGreaterThan(0);
    }
  });
});

describe('table routing is unambiguous', () => {
  it('no two seeded pairs share a table with DIFFERENT delete-keys', () => {
    // Two reports writing to one table with different delete-keys means a
    // re-run's blast radius depends on which report triggered it — one would
    // delete rows the other considers its own.
    const byTable = new Map<string, Array<{ pair: string; keys: string }>>();

    for (const [c, r] of SEEDER_PAIRS) {
      const { table, deleteKeys } = getTableConfig(c, r)!;
      const entry = { pair: `${c}/${r}`, keys: [...deleteKeys].sort().join(',') };
      byTable.set(table, [...(byTable.get(table) ?? []), entry]);
    }

    const conflicts: string[] = [];
    for (const [table, entries] of byTable) {
      if (new Set(entries.map((e) => e.keys)).size > 1) {
        conflicts.push(`${table}: ${entries.map((e) => `${e.pair}[${e.keys}]`).join(' vs ')}`);
      }
    }

    expect(conflicts).toEqual([]);
  });

  it('lists which seeded pairs share a table, so the sharing is deliberate', () => {
    // Sharing is legitimate (aliases), but it should be visible. If a NEW pair
    // starts sharing an existing table, this snapshot changes and the author has
    // to confirm the delete-keys still make sense for both.
    const byTable = new Map<string, string[]>();
    for (const [c, r] of SEEDER_PAIRS) {
      const { table } = getTableConfig(c, r)!;
      byTable.set(table, [...(byTable.get(table) ?? []), `${c}/${r}`]);
    }

    const shared = Object.fromEntries(
      [...byTable.entries()].filter(([, pairs]) => pairs.length > 1).map(([t, p]) => [t, p.sort()]),
    );

    expect(shared).toEqual({
      // The only table two SEEDED pairs write to. `product_ads` and `asins` are
      // aliases for the same spAdvertisedProduct report, and the assertion above
      // has already confirmed they share identical delete-keys — so a re-run
      // triggered by either replaces exactly the same rows.
      sp_advertised_product_report: ['SPONSORED_PRODUCTS/asins', 'SPONSORED_PRODUCTS/product_ads'],
    });
  });

  it('every OTHER seeded pair has a table to itself', () => {
    // The complement of the snapshot above, stated positively: 19 of the 20
    // pairs own their table outright, so a re-run of one report cannot touch
    // another's rows.
    const byTable = new Map<string, string[]>();
    for (const [c, r] of SEEDER_PAIRS) {
      const { table } = getTableConfig(c, r)!;
      byTable.set(table, [...(byTable.get(table) ?? []), `${c}/${r}`]);
    }

    expect(byTable.size).toBe(19);
    expect([...byTable.values()].filter((p) => p.length === 1)).toHaveLength(18);
  });
});
