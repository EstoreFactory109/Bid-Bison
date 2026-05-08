import type { MetricLabel, CounterMetric, HistogramMetric, MetricsSnapshot } from '../types/advertising.types.js';

const counters  = new Map<string, CounterMetric>();
const histograms = new Map<string, HistogramMetric>();

function labelKey(name: string, labels: MetricLabel = {}): string {
  const pairs = Object.entries(labels)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}="${v}"`)
    .join(',');
  return pairs ? `${name}{${pairs}}` : name;
}

export function incrementCounter(name: string, labels: MetricLabel = {}, amount = 1): void {
  const key = labelKey(name, labels);
  const existing = counters.get(key);
  if (existing) {
    existing.value += amount;
  } else {
    counters.set(key, { value: amount, labels });
  }
}

export function recordLatency(name: string, durationMs: number, labels: MetricLabel = {}): void {
  const key = labelKey(name, labels);
  const h = histograms.get(key);
  if (h) {
    h.count++;
    h.sum += durationMs;
    h.min  = Math.min(h.min, durationMs);
    h.max  = Math.max(h.max, durationMs);
    h.avg  = Math.round(h.sum / h.count);
  } else {
    histograms.set(key, {
      count:  1,
      sum:    durationMs,
      min:    durationMs,
      max:    durationMs,
      avg:    durationMs,
      labels,
    });
  }
}

export function getMetricsSnapshot(): MetricsSnapshot {
  const counterSnap: Record<string, CounterMetric>   = {};
  const histSnap:    Record<string, HistogramMetric> = {};

  for (const [k, v] of counters.entries())   counterSnap[k] = { ...v };
  for (const [k, v] of histograms.entries()) histSnap[k]    = { ...v };

  return { counters: counterSnap, histograms: histSnap, collectedAt: new Date().toISOString() };
}

export function resetMetrics(): void {
  counters.clear();
  histograms.clear();
}

export const METRICS = {
  WORKER_JOB_COMPLETED: 'worker_job_completed_total',
  WORKER_JOB_FAILED:    'worker_job_failed_total',
  WORKER_JOB_DURATION:  'worker_job_duration_ms',
  API_REQUEST_DURATION: 'api_request_duration_ms',
  API_REQUEST_ERROR:    'api_request_error_total',
  AMAZON_API_DURATION:  'amazon_api_duration_ms',
  AMAZON_API_ERROR:     'amazon_api_error_total',
  STRIPE_API_DURATION:  'stripe_api_duration_ms',
  STRIPE_API_ERROR:     'stripe_api_error_total',
  DB_QUERY_DURATION:    'db_query_duration_ms',
  DB_QUERY_ERROR:       'db_query_error_total',
  CIRCUIT_BREAKER_OPEN: 'circuit_breaker_open_total',
  QUEUE_JOB_ADDED:      'queue_job_added_total',
  QUEUE_STALLED:        'queue_stalled_total',
  HEALTH_CHECK_LATENCY: 'health_check_latency_ms',
} as const;
