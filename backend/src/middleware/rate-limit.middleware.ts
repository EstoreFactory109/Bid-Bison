/**
 * rate-limit.middleware.ts
 *
 * Three tiers of rate limiting applied at the Express router level:
 *
 *  authLimiter    — strict (10 req / 15 min per IP)
 *                   Applied to: login, sign-up, OTP, forgot-password
 *                   Blocks brute-force and credential stuffing.
 *
 *  apiLimiter     — moderate (300 req / 1 min per IP)
 *                   Applied to: all authenticated API routes
 *                   Prevents runaway clients from hammering the backend.
 *
 *  exportLimiter  — light (20 req / 5 min per IP)
 *                   Applied to: report-export endpoints (CPU + DB heavy)
 *                   Prevents export abuse that could overload MySQL.
 *
 * ── Store ──────────────────────────────────────────────────────────────────
 * Current: MemoryStore (per-process). Correct for PM2 fork mode (1 process).
 *
 * To upgrade to Redis-backed limiting (required if you ever run 2+ instances):
 *   1. pnpm add rate-limit-redis
 *   2. Replace all three `rateLimit({...})` calls with:
 *        rateLimit({ ..., store: new RedisStore({ sendCommand: (...args) => redisConnection.call(...args) }) })
 *      where `redisConnection` is imported from '../queues/redis.js'.
 *   3. Import: import RedisStore from 'rate-limit-redis';
 */

import rateLimit from 'express-rate-limit';
import type { Request, Response } from 'express';

const isDev = process.env.NODE_ENV !== 'production';

// ── Shared handler ────────────────────────────────────────────────────────────

function tooManyRequestsHandler(_req: Request, res: Response): void {
  res.status(429).json({
    success: false,
    message: 'Too many requests. Please wait a moment and try again.',
  });
}

// ── Auth routes — strict ──────────────────────────────────────────────────────
// Production : 10 attempts per 15 minutes per IP — blocks brute-force.
// Development: 200 attempts per 15 minutes — avoids blocking during testing.
// Covers: POST /login, POST /sign-up, POST /send-otp, POST /forgot-password,
//         POST /verify-otp, PUT /reset-password
export const authLimiter = rateLimit({
  windowMs:        15 * 60 * 1000, // 15 minutes
  limit:           isDev ? 200 : 10,
  standardHeaders: 'draft-7',
  legacyHeaders:   false,
  handler:         tooManyRequestsHandler,
  skipSuccessfulRequests: false,
});

// ── General API routes — moderate ────────────────────────────────────────────
// 300 requests per minute per IP.
// Applied globally to all /api/v1 routes that are not covered by stricter limiters.
export const apiLimiter = rateLimit({
  windowMs:        60 * 1000, // 1 minute
  limit:           300,
  standardHeaders: 'draft-7',
  legacyHeaders:   false,
  handler:         tooManyRequestsHandler,
});

// ── Report export routes — CPU/DB heavy ──────────────────────────────────────
// 20 exports per 5 minutes per IP.
export const exportLimiter = rateLimit({
  windowMs:        5 * 60 * 1000, // 5 minutes
  limit:           20,
  standardHeaders: 'draft-7',
  legacyHeaders:   false,
  handler:         tooManyRequestsHandler,
});
