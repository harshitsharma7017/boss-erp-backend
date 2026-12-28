import type { RequestHandler } from 'express';
import { isValidObjectId } from 'mongoose';
import type { Role } from '../contract';
import type { Env } from '../config/env';
import { HttpError } from '../lib/http-error';
import { SESSION_COOKIE, bearerToken, verifySession } from '../lib/session';
import { User } from '../models/user';

export interface AuthUser {
  id: string;
  role: Role;
  firstName: string;
  email: string;
  phone: string | null;
  avatarMediaId: string | null;
  mustChangePassword: boolean;
}

declare module 'express-serve-static-core' {
  interface Request {
    user?: AuthUser;
  }
}

// One generic message for every auth failure, including suspended users.
const NOT_AUTHENTICATED = 'Not authenticated';

/**
 * Verifies the session cookie and re-reads the user so role changes and suspensions apply at once.
 * While mustChangePassword is set, only routes passing allowPasswordChange get through.
 */
export function requireAuth(
  env: Pick<Env, 'JWT_SECRET'>,
  opts: { allowPasswordChange?: boolean } = {},
): RequestHandler {
  return async (req, _res, next) => {
    // The web app sends the cookie; the native apps send the same signed session as a bearer token.
    const cookie = req.cookies?.[SESSION_COOKIE];
    const token = typeof cookie === 'string' ? cookie : bearerToken(req.get('authorization'));
    if (typeof token !== 'string') throw HttpError.unauthorized(NOT_AUTHENTICATED);
    const session = await verifySession(env, token);
    if (!session || !isValidObjectId(session.sub)) throw HttpError.unauthorized(NOT_AUTHENTICATED);
    const user = await User.findById(session.sub).select('+phone');
    // ver mismatch = password changed/reset or user suspended since this session was issued.
    if (!user || user.status !== 'active' || user.tokenVersion !== session.ver) {
      throw HttpError.unauthorized(NOT_AUTHENTICATED);
    }
    if (user.mustChangePassword && !opts.allowPasswordChange) {
      throw new HttpError(403, 'Password change required', 'password_change_required');
    }
    req.user = {
      id: user.id,
      role: user.role,
      firstName: user.firstName,
      email: user.email,
      phone: user.phone ?? null,
      avatarMediaId: user.avatarMediaId ? String(user.avatarMediaId) : null,
      mustChangePassword: user.mustChangePassword,
    };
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
