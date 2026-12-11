import { rateLimit } from 'express-rate-limit';

/** Per-user limiter. Create one instance and share it where writes should count together. */
export function writeLimit(limit: number) {
  return rateLimit({
    windowMs: 60_000,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skip: (req) => req.method === 'GET',
    keyGenerator: (req) => req.user!.id,
    message: { error: { code: 'rate_limited', message: 'Too many requests, slow down' } },
  });
}
