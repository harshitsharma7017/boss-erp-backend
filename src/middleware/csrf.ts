import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { CookieOptions, RequestHandler, Response } from 'express';
import type { Env } from '../config/env';
import { HttpError } from '../lib/http-error';

export const CSRF_COOKIE = 'csrf';
export const CSRF_HEADER = 'x-csrf-token';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function csrfCookieOptions(
  env: Pick<Env, 'COOKIE_DOMAIN' | 'COOKIE_SECURE'>,
): CookieOptions {
  return {
    httpOnly: false, // the web app reads it and echoes it in X-CSRF-Token (double submit)
    sameSite: 'lax',
    secure: env.COOKIE_SECURE,
    domain: env.COOKIE_DOMAIN,
    path: '/',
  };
}

export function setCsrfCookie(
  res: Response,
  env: Pick<Env, 'COOKIE_DOMAIN' | 'COOKIE_SECURE'>,
  token?: string,
): string {
  const value = token ?? randomBytes(32).toString('hex');
  res.cookie(CSRF_COOKIE, value, csrfCookieOptions(env));
  return value;
}

function tokensMatch(a: unknown, b: unknown): boolean {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length === 0) return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

export const csrfProtection: RequestHandler = (req, _res, next) => {
  if (SAFE_METHODS.has(req.method)) return next();
  if (!tokensMatch(req.cookies?.[CSRF_COOKIE], req.get(CSRF_HEADER))) {
    throw new HttpError(403, 'Invalid CSRF token', 'csrf');
  }
  next();
};
