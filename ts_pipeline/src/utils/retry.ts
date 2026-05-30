import { logger } from './logger';

export async function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export async function withRetry<T>(
  fn: () => Promise<T>,
  options: { attempts?: number; delayMs?: number; label?: string } = {},
): Promise<T> {
  const { attempts = 3, delayMs = 1000, label = 'operation' } = options;

  for (let i = 1; i <= attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      const isLast = i === attempts;
      const msg = err instanceof Error ? err.message : String(err);
      if (isLast) {
        logger.warn(`${label} failed after ${attempts} attempts: ${msg}`);
        throw err;
      }
      logger.debug(`${label} attempt ${i} failed, retrying in ${delayMs}ms: ${msg}`);
      await sleep(delayMs * i);
    }
  }
  throw new Error('unreachable');
}
