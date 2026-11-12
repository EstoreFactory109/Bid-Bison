/**
 * Amazon marketplace ID → SP-API region. One map for the whole pipeline: the
 * SP-API client picks its endpoint from it, and the downloader stamps the same
 * region on saved SP rows (it used to keep its own NA/FE lists and default
 * everything else to EU, while the client defaulted an unknown marketplace to NA).
 */

export type SpRegion = 'na' | 'eu' | 'fe';

export const MARKETPLACE_REGION: Record<string, { spRegion: SpRegion; awsRegion: string }> = {
  ATVPDKIKX0DER: { spRegion: 'na', awsRegion: 'us-east-1' },
  A2EUQ1WTGCTBG2: { spRegion: 'na', awsRegion: 'us-east-1' },
  A1AM78C64UM0Y8: { spRegion: 'na', awsRegion: 'us-east-1' },
  A2Q3Y263D00KWC: { spRegion: 'na', awsRegion: 'us-east-1' },
  A1F83G8C2ARO7P: { spRegion: 'eu', awsRegion: 'eu-west-1' },
  A1PA6795UKMFR9: { spRegion: 'eu', awsRegion: 'eu-west-1' },
  A13V1IB3VIYZZH: { spRegion: 'eu', awsRegion: 'eu-west-1' },
  APJ6JRA9NG5V4:  { spRegion: 'eu', awsRegion: 'eu-west-1' },
  A1RKKUPIHCS9HS: { spRegion: 'eu', awsRegion: 'eu-west-1' },
  A1805IZSGTT6HS: { spRegion: 'eu', awsRegion: 'eu-west-1' },
  A1C3SOZRARQ6R3: { spRegion: 'eu', awsRegion: 'eu-west-1' },
  A2NODRKZP88ZB9: { spRegion: 'eu', awsRegion: 'eu-west-1' },
  A33AVAJ2PDY3EV: { spRegion: 'eu', awsRegion: 'eu-west-1' },
  A2VIGQ35RCS4UG: { spRegion: 'eu', awsRegion: 'eu-west-1' },
  A21TJRUUN4KGV:  { spRegion: 'eu', awsRegion: 'eu-west-1' },
  // These five were missing, so their sellers fell through to the NA endpoint
  // below — which answers an EU-authorized seller with 403 Unauthorized on every
  // call, indistinguishable from a missing role.
  AMEN7PMS3EDWL:  { spRegion: 'eu', awsRegion: 'eu-west-1' }, // Belgium
  A28R8C7NBKEWEA: { spRegion: 'eu', awsRegion: 'eu-west-1' }, // Ireland
  A17E79C6D8DWNP: { spRegion: 'eu', awsRegion: 'eu-west-1' }, // Saudi Arabia
  ARBP9OOSHTCHU:  { spRegion: 'eu', awsRegion: 'eu-west-1' }, // Egypt
  AE08WJ6YKNBMC:  { spRegion: 'eu', awsRegion: 'eu-west-1' }, // South Africa
  A19VAU5U5O7RUS: { spRegion: 'fe', awsRegion: 'us-west-2' },
  A1VC38T7YXB528: { spRegion: 'fe', awsRegion: 'us-west-2' },
  A39IBJ37TRP1C6: { spRegion: 'fe', awsRegion: 'us-west-2' },
};

/** The marketplace that stands in for an unmapped one (the SP-API client's long-standing default). */
export const DEFAULT_REGION_MARKETPLACE = 'ATVPDKIKX0DER';

/** 'NA' | 'EU' | 'FE' as stored on SP report rows; an unmapped marketplace is NA, like the client. */
export function regionLabel(marketplaceId: string): 'NA' | 'EU' | 'FE' {
  const info = MARKETPLACE_REGION[marketplaceId] ?? MARKETPLACE_REGION[DEFAULT_REGION_MARKETPLACE];
  return info.spRegion.toUpperCase() as 'NA' | 'EU' | 'FE';
}
