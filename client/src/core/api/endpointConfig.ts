export const API_BASE_URL: string =
  (import.meta as ImportMeta & { env: Record<string, string> }).env.VITE_API_URL ??
  "https://api.bidbison.com/api/v1/";
