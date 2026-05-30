type Level = 'info' | 'warn' | 'error' | 'debug';

interface LogEntry {
  ts: string;
  level: Level;
  userId?: number;
  eventId?: number;
  action?: string;
  message: string;
  [key: string]: unknown;
}

function log(level: Level, message: string, meta: Partial<LogEntry> = {}): void {
  const entry: LogEntry = {
    ts: new Date().toISOString(),
    level,
    message,
    ...meta,
  };
  const out = level === 'error' || level === 'warn' ? process.stderr : process.stdout;
  out.write(JSON.stringify(entry) + '\n');
}

export const logger = {
  info:  (message: string, meta?: Partial<LogEntry>) => log('info',  message, meta),
  warn:  (message: string, meta?: Partial<LogEntry>) => log('warn',  message, meta),
  error: (message: string, meta?: Partial<LogEntry>) => log('error', message, meta),
  debug: (message: string, meta?: Partial<LogEntry>) => log('debug', message, meta),
};
