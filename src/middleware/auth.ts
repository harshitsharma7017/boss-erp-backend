import type { RequestHandler } from 'express';
import { isValidObjectId } from 'mongoose';
import type { Role } from '@boss/shared';
import type { Env } from '../config/env';
import { HttpError } from '../lib/http-error';
import { SESSION_COOKIE, verifySession } from '../lib/session';
import { User } from '../models/user';

export interface AuthUser {
  id: string;
  role: Role;
  firstName: string;
}

declare module 'express-serve-static-core' {
  interface Request {
    user?: AuthUser;
  }
}

// One generic message for every auth failure, including suspended users.
const NOT_AUTHENTICATED = 'Not authenticated';

/** Verifies the session cookie and re-reads the user so role changes and suspensions apply at once. */
export function requireAuth(env: Pick<Env, 'JWT_SECRET'>): RequestHandler {
  return async (req, _res, next) => {
    const token = req.cookies?.[SESSION_COOKIE];
    if (typeof token !== 'string') throw HttpError.unauthorized(NOT_AUTHENTICATED);
    const session = await verifySession(env, token);
    if (!session || !isValidObjectId(session.sub)) throw HttpError.unauthorized(NOT_AUTHENTICATED);
    const user = await User.findById(session.sub);
    if (!user || user.status !== 'active') throw HttpError.unauthorized(NOT_AUTHENTICATED);
    req.user = { id: user.id, role: user.role, firstName: user.firstName };
    next();
  };
}

export function requireRole(...roles: Role[]): RequestHandler {
  return (req, _res, next) => {
    if (!req.user) throw HttpError.unauthorized(NOT_AUTHENTICATED);
    if (!roles.includes(req.user.role)) throw HttpError.forbidden();
    next();
  };
}
