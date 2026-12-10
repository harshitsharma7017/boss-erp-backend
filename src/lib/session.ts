import { SignJWT, jwtVerify } from 'jose';
import type { CookieOptions } from 'express';
import type { Role } from '../contract';
import type { Env } from '../config/env';

export const SESSION_COOKIE = 'boss_session';
export const SESSION_SECONDS = 7 * 24 * 60 * 60;

export function sessionCookieOptions(
  env: Pick<Env, 'COOKIE_DOMAIN' | 'COOKIE_SECURE'>,
): CookieOptions {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: env.COOKIE_SECURE,
    domain: env.COOKIE_DOMAIN,
    path: '/',
    maxAge: SESSION_SECONDS * 1000,
  };
}

const key = (env: Pick<Env, 'JWT_SECRET'>) => new TextEncoder().encode(env.JWT_SECRET);

export async function signSession(
  env: Pick<Env, 'JWT_SECRET'>,
  user: { id: string; role: Role; tokenVersion: number },
): Promise<string> {
  return new SignJWT({ role: user.role, ver: user.tokenVersion })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(user.id)
    .setIssuedAt()
    .setExpirationTime(`${SESSION_SECONDS}s`)
    .sign(key(env));
}

export async function verifySession(
  env: Pick<Env, 'JWT_SECRET'>,
  token: string,
): Promise<{ sub: string; role: string; ver: number } | null> {
  try {
    const { payload } = await jwtVerify(token, key(env), { algorithms: ['HS256'] });
    const { sub, role, ver } = payload;
    if (typeof sub !== 'string' || typeof role !== 'string' || typeof ver !== 'number') return null;
    return { sub, role, ver };
  } catch {
    return null;
  }
}
