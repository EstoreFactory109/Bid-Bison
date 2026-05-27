type LogLevel = "log" | "info" | "warn" | "error";

const isProduction = (): boolean =>
  (import.meta as ImportMeta & { env: Record<string, string> }).env.PROD === true ||
  (import.meta as ImportMeta & { env: Record<string, string> }).env.VITE_APP_ENV === "STAGING";

const emit = (level: LogLevel, ...args: unknown[]): void => {
  if (isProduction()) return;
  // eslint-disable-next-line no-console
  console[level](...args);
};

export const logger = {
  log: (...args: unknown[]) => emit("log", ...args),
  info: (...args: unknown[]) => emit("info", ...args),
  warn: (...args: unknown[]) => emit("warn", ...args),
  error: (...args: unknown[]) => emit("error", ...args),
};
