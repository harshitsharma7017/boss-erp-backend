import { pino, type Logger } from 'pino';
import type { Env } from '../config/env';

export const REDACT_PATHS = [
  'req.headers.cookie',
  'req.headers.authorization',
  'req.headers["x-csrf-token"]',
  'req.query.mt',
  'res.headers["set-cookie"]',
  'phone',
  '*.phone',
  'req.body.phone',
  '*.apiKey',
  '*.GEMINI_API_KEY',
  '*["x-goog-api-key"]',
];

export function createLogger(env: Pick<Env, 'NODE_ENV'>): Logger {
  return pino({
    level: env.NODE_ENV === 'test' || process.env.VITEST ? 'silent' : 'info',
    redact: { paths: REDACT_PATHS, censor: '[redacted]' },
    ...(env.NODE_ENV === 'development'
      ? { transport: { target: 'pino-pretty', options: { colorize: true } } }
      : {}),
  });
}
