import https from 'node:https';

/**
 * One Login-with-Amazon refresh_token -> access_token exchange, shared by the hourly
 * token-refresh worker, the Advertising API client and the product-image sync.
 *
 * node:https with `agent: false` on purpose: the global fetch() pools connections via
 * undici, and after ~60 s idle Amazon's server (or a NAT in between) closes the
 * connection silently. The next refresh then reuses the dead socket and fails with
 * ECONNRESET. A new TCP connection per refresh avoids that. 15 s timeout.
 */
export const LWA_TOKEN_URL = 'https://api.amazon.com/auth/o2/token';

export interface LwaToken { access_token: string; expires_in?: number }

export interface LwaRefreshInput {
  refresh_token: string;
  client_id: string;
  client_secret: string;
}

export interface LwaRefreshOptions {
  /** Error to reject with for a non-2xx answer (callers keep their own wording/classes). */
  httpError?: (status: number, body: string) => Error;
  /** Prefix for the timeout / invalid-JSON errors, e.g. "Token refresh". */
  label?: string;
  timeoutMs?: number;
}

export function lwaRefresh(input: LwaRefreshInput, opts: LwaRefreshOptions = {}): Promise<LwaToken> {
  const label = opts.label ?? 'Token refresh';
  const postData = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: input.refresh_token,
    client_id: input.client_id,
    client_secret: input.client_secret,
  }).toString();
  const url = new URL(LWA_TOKEN_URL);

  return new Promise<LwaToken>((resolve, reject) => {
    const req = https.request(
      {
        hostname: url.hostname,
        path: url.pathname,
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Content-Length': Buffer.byteLength(postData),
        },
        agent: false,
        timeout: opts.timeoutMs ?? 15_000,
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => { text += chunk; });
        res.on('end', () => {
          const status = res.statusCode ?? 0;
          if (status < 200 || status >= 300) {
            reject(opts.httpError ? opts.httpError(status, text) : new Error(`${label} HTTP ${status}: ${text}`));
            return;
          }
          try {
            resolve(JSON.parse(text) as LwaToken);
          } catch {
            reject(new Error(`${label}: invalid JSON in LWA response`));
          }
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error(`${label} request timed out`)));
    req.on('error', reject);
    req.write(postData);
    req.end();
  });
}
