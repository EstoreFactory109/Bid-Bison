import type { ExecutionMode } from '../types/advertising.types.js';

export type AuditEntityType = 'campaign' | 'keyword' | 'target' | 'ad_group' | 'placement' | 'product_ad' | 'sb_ad';
export type AuditStatus = 'preview' | 'applied' | 'failed';

export interface AuditEvent {
  entity_type: AuditEntityType;
  entity_id: string;
  action: string;
  old_value: Record<string, unknown> | null;
  new_value: Record<string, unknown>;
  mode: ExecutionMode;
  status: AuditStatus;
  error?: string;
  timestamp: number;
  source_rule_id?: number;
}

export interface RollbackSnapshot {
  entity_id: string;
  entity_type: string;
  rollback_data: Record<string, unknown>;
  captured_at: number;
}

export interface MutationHistory {
  mutation_id: string;
  user_id: string;
  marketplace_id: string;
  mode: ExecutionMode;
  actions: AuditEvent[];
  started_at: number;
  completed_at?: number;
  status: 'pending' | 'completed' | 'partial' | 'failed';
  affected_count: number;
  failed_count: number;
}

export function createAuditEvent(
  entityType: AuditEntityType,
  entityId: string,
  action: string,
  oldValue: Record<string, unknown> | null,
  newValue: Record<string, unknown>,
  mode: ExecutionMode,
  sourceRuleId?: number,
): AuditEvent {
  return {
    entity_type: entityType,
    entity_id: entityId,
    action,
    old_value: oldValue,
    new_value: newValue,
    mode,
    status: mode === 'dry_run' ? 'preview' : 'applied',
    timestamp: Date.now(),
    source_rule_id: sourceRuleId,
  };
}

export function createRollbackSnapshot(
  entityId: string,
  entityType: string,
  currentState: Record<string, unknown>,
): RollbackSnapshot {
  return {
    entity_id: entityId,
    entity_type: entityType,
    rollback_data: { ...currentState },
    captured_at: Date.now(),
  };
}

export function initMutationHistory(
  userId: string,
  marketplaceId: string,
  mode: ExecutionMode,
): MutationHistory {
  return {
    mutation_id: `mut_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    user_id: userId,
    marketplace_id: marketplaceId,
    mode,
    actions: [],
    started_at: Date.now(),
    status: 'pending',
    affected_count: 0,
    failed_count: 0,
  };
}

export function finalizeMutationHistory(entry: MutationHistory): MutationHistory {
  const failed = entry.actions.filter(a => a.status === 'failed').length;
  const applied = entry.actions.filter(a => a.status !== 'failed').length;
  return {
    ...entry,
    completed_at: Date.now(),
    status: failed === 0 ? 'completed' : applied === 0 ? 'failed' : 'partial',
    affected_count: applied,
    failed_count: failed,
  };
}

export function formatMutationSummary(entry: MutationHistory): Record<string, unknown> {
  return {
    mutation_id: entry.mutation_id,
    mode: entry.mode,
    status: entry.status,
    affected_count: entry.affected_count,
    failed_count: entry.failed_count,
    duration_ms: entry.completed_at ? entry.completed_at - entry.started_at : null,
    actions: entry.actions.map(a => ({
      entity_type: a.entity_type,
      entity_id:   a.entity_id,
      action:      a.action,
      status:      a.status,
      error:       a.error ?? null,
      // What was sent (e.g. a bid held at the max bid), so a page can show it without reloading.
      new_value:   a.new_value ?? null,
    })),
  };
}
