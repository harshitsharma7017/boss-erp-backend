import type { RequestHandler } from 'express';
import { isValidObjectId } from 'mongoose';
import { ALL_GYMS, GYM_HEADER, type Role } from '../contract';
import type { Env } from '../config/env';
import {
  fallbackScope,
  runAllGyms,
  runInScope,
  runSystem,
  type GymScope,
} from '../lib/gym-context';
import { HttpError } from '../lib/http-error';
import { Gym } from '../models/gym';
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
  /** Home gym; null for the owner. */
  gymId: string | null;
}

declare module 'express-serve-static-core' {
  interface Request {
    user?: AuthUser;
    /** The owner asked for All gyms (or chose no gym while having several); see allowAllGyms. */
    allGymsAsked?: boolean;
  }
}

const READS = new Set(['GET', 'HEAD', 'OPTIONS']);

async function loadGym(id: string) {
  if (!isValidObjectId(id)) return null;
  return runSystem(() => Gym.findById(id, { active: 1 }).lean().exec());
}

/** Works out which gym this request is in; see the plan's "Request scope". */
async function resolveScope(
  req: Parameters<RequestHandler>[0],
  user: AuthUser,
): Promise<GymScope | undefined> {
  const asked = (req.get(GYM_HEADER) ?? '').trim();
  if (user.role !== 'owner') {
    if (!user.gymId) throw new HttpError(403, 'No gym is set for this account', 'no_gym');
    if (asked && asked !== user.gymId)
      throw new HttpError(403, 'That belongs to another gym', 'wrong_gym');
    const gym = await loadGym(user.gymId);
    if (gym && !gym.active && !READS.has(req.method)) throw gymArchived();
    return { kind: 'gym', gymId: user.gymId };
  }
  if (asked && asked !== ALL_GYMS) {
    const gym = await loadGym(asked);
    if (!gym) throw new HttpError(404, 'Unknown gym', 'gym_not_found');
    if (!gym.active && !READS.has(req.method)) throw gymArchived();
    return { kind: 'gym', gymId: asked };
  }
  if (!asked) {
    // No header: an owner with exactly one active gym works in it, as before multiple gyms.
    const gyms = await runSystem(() =>
      Gym.find({ active: true }, { _id: 1 }).limit(2).lean().exec(),
    );
    if (gyms.length === 1) return { kind: 'gym', gymId: String(gyms[0]!._id) };
    if (gyms.length === 0) return fallbackScope(); // no gyms at all: only the tests' default gym
  }
  req.allGymsAsked = true;
  // All gyms: the owner reads across every gym. A write needs one gym (which gym would a new record
  // belong to?), so it answers gym_required.
  return READS.has(req.method) ? { kind: 'all' } : { kind: 'none' };
}

const gymArchived = () => new HttpError(409, 'This gym is archived and read-only', 'gym_archived');

/**
 * An owner who asked for All gyms gets totals over every gym, also on a non-read route (none today;
 * every read already runs across all gyms). Anyone else keeps their one gym. Put it after requireAuth.
 */
export function allowAllGyms(): RequestHandler {
  return (req, _res, next) => {
    if (req.user?.role === 'owner' && req.allGymsAsked) return runAllGyms(next);
    next();
  };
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
    const user = await runSystem(() => User.findById(session.sub).select('+phone').exec());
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
      gymId: user.role === 'owner' || !user.gymId ? null : String(user.gymId),
    };
    const scope = await resolveScope(req, req.user);
    // Everything after this (handlers, services, their awaits) runs in the request's gym.
    if (scope) runInScope(scope, next);
    else next();
  };
}

export function requireRole(...roles: Role[]): RequestHandler {
  return (req, _res, next) => {
    if (!req.user) throw HttpError.unauthorized(NOT_AUTHENTICATED);
    if (!roles.includes(req.user.role)) throw HttpError.forbidden();
    next();
  };
}
