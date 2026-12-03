/**
 * History page "Type of change" filter (`GET /history?kind=`), and the change-type words the
 * search box understands ("blocked", "negative", "budget"...): a search for such a word also
 * finds changes of that kind, not only keywords or campaigns whose name contains it.
 *
 * Each kind is a condition on `change_events.entity_type` / `field` (see ChangeEntityType and
 * ChangeField in services/change-event.service.ts). The conditions are fixed SQL with no user
 * input. Pure, for the tests.
 */

export const HISTORY_KINDS = [
  'bid', 'budget', 'added', 'negative', 'state', 'placement', 'strategy', 'schedule', 'other',
] as const;
export type HistoryKind = (typeof HISTORY_KINDS)[number];

const NEGATIVE_TYPES = `('negative_keyword','negative_target')`;

const KNOWN: Record<Exclude<HistoryKind, 'other'>, string> = {
  bid: `field = 'bid'`,
  budget: `field = 'budget'`,
  // Keywords, targets, products and campaigns added (a negative added is "negative").
  added: `(field = 'created' AND entity_type NOT IN ${NEGATIVE_TYPES})`,
  // Search terms blocked and negatives added or removed.
  negative: `entity_type IN ${NEGATIVE_TYPES}`,
  state: `(field = 'state' AND entity_type NOT IN ${NEGATIVE_TYPES})`,
  placement: `field IN ('placement_top','placement_rest','placement_product','reach')`,
  strategy: `entity_type IN ('strategy','rule')`,
  schedule: `entity_type = 'schedule'`,
};

export function isHistoryKind(v: unknown): v is HistoryKind {
  return typeof v === 'string' && (HISTORY_KINDS as readonly string[]).includes(v);
}

/** The SQL condition for one kind. `other` is every change none of the named kinds covers. */
export function historyKindSql(kind: HistoryKind): string {
  if (kind === 'other') return `NOT (${Object.values(KNOWN).join(' OR ')})`;
  return KNOWN[kind];
}

/** Words (lower case) that name a kind of change in the search box. */
const WORDS: Array<[Exclude<HistoryKind, 'other'>, string[]]> = [
  ['negative', ['blocked', 'block', 'blocks', 'negative', 'negatives', 'negated', 'negate']],
  ['bid', ['bid', 'bids']],
  ['budget', ['budget', 'budgets']],
  ['state', ['paused', 'pause', 'enabled', 'enable', 'resumed']],
  ['placement', ['placement', 'placements']],
  ['added', ['added', 'harvested', 'harvest']],
  ['strategy', ['strategy', 'strategies']],
  ['schedule', ['schedule', 'dayparting', 'day-parting']],
];

/** The kinds a search text names ("blocked terms" -> negative). Empty when it names none. */
export function searchKinds(text: string): HistoryKind[] {
  const tokens = new Set(text.toLowerCase().split(/[^a-z-]+/).filter(Boolean));
  return WORDS.filter(([, words]) => words.some((w) => tokens.has(w))).map(([k]) => k);
}
