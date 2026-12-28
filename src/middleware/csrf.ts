import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { CookieOptions, RequestHandler, Response } from 'express';
import type { Env } from '../config/env';
import { HttpError } from '../lib/http-error';
import { NATIVE_CLIENT_HEADER, SESSION_COOKIE, bearerToken } from '../lib/session';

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

/**
 * A native app request carries no ambient credential: no session cookie, only a bearer token or the
 * native header, neither of which a browser sends cross-site without CORS approval. CSRF does not apply.
 */
const isNativeRequest = (req: Parameters<RequestHandler>[0]) =>
  req.cookies?.[SESSION_COOKIE] === undefined &&
  (bearerToken(req.get('authorization')) !== undefined ||
    req.get(NATIVE_CLIENT_HEADER) === 'native');

export const csrfProtection: RequestHandler = (req, _res, next) => {
  if (SAFE_METHODS.has(req.method) || isNativeRequest(req)) return next();
  if (!tokensMatch(req.cookies?.[CSRF_COOKIE], req.get(CSRF_HEADER))) {
    throw new HttpError(403, 'Invalid CSRF token', 'csrf');
  }
  next();
};
