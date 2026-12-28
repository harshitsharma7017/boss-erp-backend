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
    if (payload.typ !== undefined) return null; // a media token is not a session
    const { sub, role, ver } = payload;
    if (typeof sub !== 'string' || typeof role !== 'string' || typeof ver !== 'number') return null;
    return { sub, role, ver };
  } catch {
    return null;
  }
}

/** Native clients send this header; it marks a request that wants (or carries) a bearer session. */
export const NATIVE_CLIENT_HEADER = 'x-boss-client';
export const MEDIA_TOKEN_SECONDS = 24 * 60 * 60;

/** The session token from `Authorization: Bearer`, or undefined. */
export function bearerToken(header: string | undefined): string | undefined {
  const m = /^Bearer ([\w.-]{20,2000})$/.exec(header ?? '');
  return m?.[1];
}

/**
 * A token that only opens stored images (`/media/u`). The native apps add it to image URLs because an
 * <img> cannot send the bearer session. It never works as a session, and a session never works as it.
 */
export async function signMediaToken(
  env: Pick<Env, 'JWT_SECRET'>,
  userId: string,
): Promise<{ token: string; expiresAt: Date }> {
  const expiresAt = new Date(Date.now() + MEDIA_TOKEN_SECONDS * 1000);
  const token = await new SignJWT({ typ: 'media' })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(userId)
    .setIssuedAt()
    .setExpirationTime(Math.floor(expiresAt.getTime() / 1000))
    .sign(key(env));
  return { token, expiresAt };
}

export async function verifyMediaToken(
  env: Pick<Env, 'JWT_SECRET'>,
  token: string,
): Promise<boolean> {
  try {
    const { payload } = await jwtVerify(token, key(env), { algorithms: ['HS256'] });
    return payload.typ === 'media' && typeof payload.sub === 'string';
  } catch {
    return false;
  }
}
