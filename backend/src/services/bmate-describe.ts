/**
 * A History change as B Mate reads it: short, factual, no ids it does not need.
 */
import type { ChangeEventRow } from '../repositories/change-event.repository.js';
import type { HistoryItem } from './change-undo.service.js';

/** The facts of one change, as B Mate reads them (no undo check, no effect). */
export function describeEvent(i: ChangeEventRow, currency: string): Record<string, unknown> {
  const money = (v: string | null): string | null => (v == null || v === '' || !Number.isFinite(Number(v)) ? v : `${currency}${Number(v).toFixed(2)}`);
  const isMoney = i.field === 'bid' || i.field === 'budget';
  return {
    change_id: i.id,
    when: new Date(i.created_at * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC',
    what: `${i.entity_type} ${i.field}`,
    name: i.entity_label,
    campaign: i.campaign_name,
    from: isMoney ? money(i.old_value) : i.old_value,
    to: isMoney ? money(i.new_value) : i.new_value,
    by: i.source === 'you' ? 'the seller (or an admin)' : `Bid Bison ${i.source}${i.source_name ? ` (${i.source_name})` : ''}`,
    undone: i.status === 'undone',
  };
}

export function describeForTool(i: HistoryItem, currency: string): Record<string, unknown> {
  return {
    ...describeEvent(i, currency),
    can_undo: i.can_undo,
    ...(i.can_undo ? {} : { cant_undo_reason: i.cant_undo_reason }),
    effect: i.effect ? { verdict: i.effect.verdict, days: i.effect.days, before: i.effect.before, after: i.effect.after } : null,
  };
}
