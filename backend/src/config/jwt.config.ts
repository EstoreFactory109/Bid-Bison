import 'dotenv/config';

export const jwtConfig = {
  secret: process.env['JWT_SECRET'] ?? 'changeme_in_production',
  issuer: process.env['JWT_ISSUER'] ?? 'bidbison',
  audience: process.env['JWT_AUDIENCE'] ?? 'bidbison-app',
  jwtId: process.env['JWT_ID'] ?? 'bidbison-jwt',
  expiresIn: '7d',
} as const;
