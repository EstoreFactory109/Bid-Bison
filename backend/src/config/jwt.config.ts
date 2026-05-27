import 'dotenv/config';

const secret = process.env['JWT_SECRET'];

if (!secret) {
  if (process.env['NODE_ENV'] === 'production') {
    // Hard fail — a missing secret in production means tokens are forgeable
    throw new Error(
      '[FATAL] JWT_SECRET environment variable is not set. ' +
      'The server cannot start without a strong secret in production.',
    );
  } else {
    // Loud warning in dev/test so it never gets silently shipped
    console.warn(
      '[WARN] JWT_SECRET is not set. ' +
      'Using insecure placeholder — set JWT_SECRET before deploying.',
    );
  }
}

export const jwtConfig = {
  secret: secret ?? 'dev_only_insecure_placeholder_do_not_ship',
  issuer:   process.env['JWT_ISSUER']   ?? 'bidbison',
  audience: process.env['JWT_AUDIENCE'] ?? 'bidbison-app',
  jwtId:    process.env['JWT_ID']       ?? 'bidbison-jwt',
  expiresIn: '7d',
} as const;
