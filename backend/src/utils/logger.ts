import chalk from 'chalk';

type LogLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error';
type LogContext = Record<string, unknown>;

const LEVEL_PRIORITY: Record<LogLevel, number> = {
  trace: 0,
  debug: 1,
  info:  2,
  warn:  3,
  error: 4,
};

function resolveLevel(): LogLevel {
  const env = (process.env['LOG_LEVEL'] ?? 'info').toLowerCase();
  return (env in LEVEL_PRIORITY ? env : 'info') as LogLevel;
}

function shouldLog(level: LogLevel): boolean {
  return LEVEL_PRIORITY[level] >= LEVEL_PRIORITY[resolveLevel()];
}

function formatEntry(level: LogLevel, message: string, ctx?: LogContext, correlationId?: string): string {
  const ts   = new Date().toISOString();
  const base = `[${level.toUpperCase().padEnd(5)}] ${ts}`;
  const cid  = correlationId ? ` cid=${correlationId}` : '';
  const meta = ctx && Object.keys(ctx).length > 0 ? ` | ${JSON.stringify(ctx)}` : '';
  return `${base}${cid} ${message}${meta}`;
}

function colorize(level: LogLevel, text: string): string {
  switch (level) {
    case 'trace': return chalk.gray(text);
    case 'debug': return chalk.cyan(text);
    case 'info':  return chalk.green(text);
    case 'warn':  return chalk.yellow(text);
    case 'error': return chalk.red(text);
  }
}

function emit(level: LogLevel, message: string, ctx?: LogContext, correlationId?: string): void {
  if (!shouldLog(level)) return;
  const line = formatEntry(level, message, ctx, correlationId);
  const colored = colorize(level, line);
  if (level === 'error' || level === 'warn') {
    console.error(colored);
  } else {
    console.log(colored);
  }
}

export const logger = {
  trace: (message: string, ctx?: LogContext, cid?: string) => emit('trace', message, ctx, cid),
  debug: (message: string, ctx?: LogContext, cid?: string) => emit('debug', message, ctx, cid),
  info:  (message: string, ctx?: LogContext, cid?: string) => emit('info',  message, ctx, cid),
  warn:  (message: string, ctx?: LogContext, cid?: string) => emit('warn',  message, ctx, cid),
  error: (message: string, ctx?: LogContext, cid?: string) => emit('error', message, ctx, cid),

  // Worker-scoped logger — automatically tags logs with worker name + job ID
  worker(workerName: string, jobId?: string) {
    const base: LogContext = { worker: workerName, ...(jobId ? { jobId } : {}) };
    const merge = (ctx?: LogContext): LogContext => ({ ...base, ...ctx });
    return {
      trace: (msg: string, ctx?: LogContext) => emit('trace', msg, merge(ctx)),
      debug: (msg: string, ctx?: LogContext) => emit('debug', msg, merge(ctx)),
      info:  (msg: string, ctx?: LogContext) => emit('info',  msg, merge(ctx)),
      warn:  (msg: string, ctx?: LogContext) => emit('warn',  msg, merge(ctx)),
      error: (msg: string, ctx?: LogContext) => emit('error', msg, merge(ctx)),
    };
  },
};
