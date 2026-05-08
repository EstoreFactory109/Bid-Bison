import type { CircuitState, CircuitBreakerStatus } from '../types/advertising.types.js';
import { incrementCounter, METRICS } from './op-metrics.util.js';
import { logger } from './logger.js';

interface CircuitBreakerConfig {
  name:               string;
  failureThreshold:   number;  // consecutive failures before opening
  resetTimeoutMs:     number;  // how long to stay OPEN before trying HALF_OPEN
  halfOpenMaxCalls:   number;  // successful calls needed to close from HALF_OPEN
}

export class CircuitBreaker {
  private state:          CircuitState = 'CLOSED';
  private failures:       number       = 0;
  private successes:      number       = 0;
  private lastFailureAt:  number | null = null;
  private openedAt:       number | null = null;

  constructor(private readonly cfg: CircuitBreakerConfig) {}

  async execute<T>(fn: () => Promise<T>): Promise<T> {
    if (this.state === 'OPEN') {
      const elapsed = Date.now() - (this.openedAt ?? 0);
      if (elapsed >= this.cfg.resetTimeoutMs) {
        this.transitionTo('HALF_OPEN');
      } else {
        const retryIn = Math.ceil((this.cfg.resetTimeoutMs - elapsed) / 1000);
        throw new Error(
          `Circuit breaker "${this.cfg.name}" is OPEN. Retry in ${retryIn}s.`,
        );
      }
    }

    try {
      const result = await fn();
      this.onSuccess();
      return result;
    } catch (err) {
      this.onFailure();
      throw err;
    }
  }

  getStatus(): CircuitBreakerStatus {
    const status: CircuitBreakerStatus = {
      name:      this.cfg.name,
      state:     this.state,
      failures:  this.failures,
      successes: this.successes,
    };
    if (this.lastFailureAt) {
      status.lastFailure = new Date(this.lastFailureAt).toISOString();
    }
    if (this.state === 'OPEN' && this.openedAt) {
      status.nextRetry = new Date(this.openedAt + this.cfg.resetTimeoutMs).toISOString();
    }
    return status;
  }

  private onSuccess(): void {
    this.failures = 0;
    if (this.state === 'HALF_OPEN') {
      this.successes++;
      if (this.successes >= this.cfg.halfOpenMaxCalls) {
        this.transitionTo('CLOSED');
      }
    }
  }

  private onFailure(): void {
    this.failures++;
    this.lastFailureAt = Date.now();
    if (this.state === 'HALF_OPEN') {
      this.transitionTo('OPEN');
    } else if (this.state === 'CLOSED' && this.failures >= this.cfg.failureThreshold) {
      this.transitionTo('OPEN');
    }
  }

  private transitionTo(next: CircuitState): void {
    const prev = this.state;
    this.state = next;
    if (next === 'OPEN') {
      this.openedAt  = Date.now();
      this.successes = 0;
      incrementCounter(METRICS.CIRCUIT_BREAKER_OPEN, { name: this.cfg.name });
      logger.warn(`circuit-breaker: "${this.cfg.name}" ${prev} → OPEN after ${this.failures} failures`);
    } else if (next === 'HALF_OPEN') {
      this.successes = 0;
      logger.info(`circuit-breaker: "${this.cfg.name}" OPEN → HALF_OPEN (testing recovery)`);
    } else if (next === 'CLOSED') {
      this.failures  = 0;
      this.openedAt  = null;
      logger.info(`circuit-breaker: "${this.cfg.name}" HALF_OPEN → CLOSED (recovered)`);
    }
  }
}

// Singleton circuit breakers for external dependencies
export const amazonCircuitBreaker = new CircuitBreaker({
  name:             'amazon-advertising-api',
  failureThreshold: 5,
  resetTimeoutMs:   60_000,   // 1 minute before retry
  halfOpenMaxCalls: 2,
});

export const stripeCircuitBreaker = new CircuitBreaker({
  name:             'stripe-api',
  failureThreshold: 3,
  resetTimeoutMs:   30_000,   // 30 seconds before retry
  halfOpenMaxCalls: 1,
});

export function getAllCircuitBreakerStatuses(): CircuitBreakerStatus[] {
  return [amazonCircuitBreaker.getStatus(), stripeCircuitBreaker.getStatus()];
}
