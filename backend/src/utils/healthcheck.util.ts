import type { ComponentHealth, HealthState, SystemHealth } from '../types/advertising.types.js';
import { redisConnection } from '../queues/redis.js';
import { pool } from '../config/db.js';
import { getTenantPool } from '../lib/tenant-db.js';
import { recordLatency, METRICS } from './op-metrics.util.js';

const TIMEOUT_MS = 5_000;

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`Timed out after ${ms}ms`)), ms),
    ),
  ]);
}

async function timed(fn: () => Promise<void>): Promise<{ latencyMs: number; error?: string }> {
  const start = Date.now();
  try {
    await fn();
    return { latencyMs: Date.now() - start };
  } catch (err) {
    return {
      latencyMs: Date.now() - start,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function checkRedis(): Promise<ComponentHealth> {
  const { latencyMs, error } = await timed(() =>
    withTimeout(redisConnection.ping().then(() => undefined), TIMEOUT_MS),
  );
  recordLatency(METRICS.HEALTH_CHECK_LATENCY, latencyMs, { component: 'redis' });
  return {
    name:      'redis',
    state:     error ? 'unhealthy' : 'healthy',
    latencyMs,
    message:   error,
    checkedAt: new Date().toISOString(),
  };
}

export async function checkMySQL(): Promise<ComponentHealth> {
  const { latencyMs, error } = await timed(async () => {
    const conn = await withTimeout(pool.getConnection(), TIMEOUT_MS);
    try {
      await conn.query('SELECT 1');
    } finally {
      conn.release();
    }
  });
  recordLatency(METRICS.HEALTH_CHECK_LATENCY, latencyMs, { component: 'mysql' });
  return {
    name:      'mysql',
    state:     error ? 'unhealthy' : 'healthy',
    latencyMs,
    message:   error,
    checkedAt: new Date().toISOString(),
  };
}

export async function checkTenantDB(dbName: string): Promise<ComponentHealth> {
  const { latencyMs, error } = await timed(async () => {
    const tenantPool = getTenantPool(dbName);
    const conn = await withTimeout(tenantPool.getConnection(), TIMEOUT_MS);
    try {
      await conn.query('SELECT 1');
    } finally {
      conn.release();
    }
  });
  recordLatency(METRICS.HEALTH_CHECK_LATENCY, latencyMs, { component: 'tenant_db' });
  return {
    name:      `tenant:${dbName}`,
    state:     error ? 'unhealthy' : 'healthy',
    latencyMs,
    message:   error,
    checkedAt: new Date().toISOString(),
  };
}

export async function checkAmazonAPI(): Promise<ComponentHealth> {
  // Lightweight DNS + TCP check against the Amazon Ads API endpoint
  const { latencyMs, error } = await timed(() =>
    withTimeout(
      fetch('https://advertising-api.amazon.com', { method: 'HEAD' }).then(() => undefined),
      TIMEOUT_MS,
    ),
  );
  // 401/403 means the server responded — the API is reachable
  recordLatency(METRICS.HEALTH_CHECK_LATENCY, latencyMs, { component: 'amazon_api' });
  return {
    name:      'amazon-advertising-api',
    state:     error ? 'degraded' : 'healthy',
    latencyMs,
    message:   error,
    checkedAt: new Date().toISOString(),
  };
}

export async function checkStripe(): Promise<ComponentHealth> {
  // Check Stripe API reachability with a minimal authenticated call
  const { latencyMs, error } = await timed(() =>
    withTimeout(
      fetch('https://api.stripe.com/v1/prices?limit=1', {
        headers: {
          Authorization: `Bearer ${process.env['STRIPE_SECRET_KEY'] ?? ''}`,
        },
      }).then((r) => {
        if (!r.ok && r.status !== 401) {
          throw new Error(`Stripe responded with HTTP ${r.status}`);
        }
      }),
      TIMEOUT_MS,
    ),
  );
  recordLatency(METRICS.HEALTH_CHECK_LATENCY, latencyMs, { component: 'stripe' });
  return {
    name:      'stripe-api',
    state:     error ? 'degraded' : 'healthy',
    latencyMs,
    message:   error,
    checkedAt: new Date().toISOString(),
  };
}

function aggregateState(components: ComponentHealth[]): HealthState {
  if (components.some((c) => c.state === 'unhealthy')) return 'unhealthy';
  if (components.some((c) => c.state === 'degraded'))  return 'degraded';
  return 'healthy';
}

export async function getSystemHealth(): Promise<SystemHealth> {
  const [redisHealth, mysqlHealth] = await Promise.all([checkRedis(), checkMySQL()]);
  const components = [redisHealth, mysqlHealth];
  return {
    status:     aggregateState(components),
    uptime:     process.uptime(),
    components,
    checkedAt:  new Date().toISOString(),
  };
}

export async function getIntegrationHealth(): Promise<{
  components: ComponentHealth[];
  status: HealthState;
  checkedAt: string;
}> {
  const [amazonHealth, stripeHealth] = await Promise.all([checkAmazonAPI(), checkStripe()]);
  const components = [amazonHealth, stripeHealth];
  return {
    status:     aggregateState(components),
    components,
    checkedAt:  new Date().toISOString(),
  };
}
