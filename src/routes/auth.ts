import { Router, type Request, type Response } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import {
  authSessionSchema,
  changePasswordSchema,
  loginSchema,
  updatePhoneSchema,
  mediaTokenSchema,
} from '../contract';
import type { Env } from '../config/env';
import { audit } from '../lib/audit';
import { HttpError } from '../lib/http-error';
import {
  assertAcceptableNewPassword,
  hashPassword,
  verifyDummy,
  verifyPassword,
} from '../lib/password';
import {
  NATIVE_CLIENT_HEADER,
  SESSION_COOKIE,
  sessionCookieOptions,
  signMediaToken,
  signSession,
} from '../lib/session';
import { requireAuth } from '../middleware/auth';
import { CSRF_COOKIE, csrfCookieOptions, setCsrfCookie } from '../middleware/csrf';
import { User } from '../models/user';
import { avatarUrlFor } from '../services/profile/avatar';
import { runSystem } from '../lib/gym-context';
import { gymRefFor } from '../services/gyms/gyms';

export const LOGIN_MAX_ATTEMPTS = 10;
export const LOGIN_WINDOW_MS = 15 * 60 * 1000;

interface SessionUser {
  id: string;
  firstName: string;
  email: string;
  phone?: string | null;
  avatarMediaId?: unknown;
  gymId?: unknown;
  role: 'owner' | 'admin' | 'trainer' | 'member';
  tokenVersion: number;
  mustChangePassword: boolean;
}

/** The web app gets an httpOnly cookie; a native app (X-Boss-Client: native) gets the token in the body. */
async function startSession(env: Env, req: Request, res: Response, user: SessionUser) {
  const avatarUrl = await avatarUrlFor(user.avatarMediaId as string | null, env.mediaPublicBase);
  const token = await signSession(env, user);
  const native = req.get(NATIVE_CLIENT_HEADER) === 'native';
  if (!native) res.cookie(SESSION_COOKIE, token, sessionCookieOptions(env));
  return authSessionSchema.parse({
    ...(native ? { token } : {}),
    user: {
      id: user.id,
      firstName: user.firstName,
      email: user.email,
      phone: user.phone ?? null,
      avatarUrl,
      role: user.role,
      gym: user.role === 'owner' ? null : await gymRefFor(user.gymId),
    },
    mustChangePassword: user.mustChangePassword,
  });
}

export function authRouter(env: Env): Router {
  const router = Router();

  // In-memory store: counts are per process and reset on restart. Swap in a Redis store once
  // Redis is wired up (needed anyway if the API runs on more than one instance).
  const loginLimiter = rateLimit({
    windowMs: LOGIN_WINDOW_MS,
    limit: LOGIN_MAX_ATTEMPTS,
    skipSuccessfulRequests: true,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) =>
      `${ipKeyGenerator(req.ip ?? '')}|${String(req.body?.email ?? '')
        .trim()
        .toLowerCase()}`,
    handler: (_req, _res, next) =>
      next(new HttpError(429, 'Too many attempts. Try again later.', 'rate_limited')),
  });

  router.post('/login', loginLimiter, async (req, res) => {
    const { email, password } = loginSchema.parse(req.body);
    const invalid = () => HttpError.unauthorized('Invalid email or password');

    // Sign-in is global by email (any gym); the request's gym comes from the user afterwards.
    const user = await runSystem(() =>
      User.findOne({ email }).select('+passwordHash +phone').exec(),
    );
    if (!user || !user.passwordHash) {
      await verifyDummy(password);
      throw invalid();
    }
    const ok = await verifyPassword(user.passwordHash, password);
    if (!ok || user.status !== 'active') throw invalid();

    const body = await startSession(env, req, res, user);
    if (!body.token) setCsrfCookie(res, env);
    res.json(body);
  });

  // Issues (or re-issues) the readable csrf cookie; the web app calls this on load.
  router.get('/csrf', (req, res) => {
    const existing = req.cookies?.[CSRF_COOKIE];
    const csrfToken = setCsrfCookie(
      res,
      env,
      typeof existing === 'string' && existing ? existing : undefined,
    );
    res.json({ csrfToken });
  });

  router.get('/me', requireAuth(env, { allowPasswordChange: true }), async (req, res) => {
    const { id, firstName, email, phone, role, mustChangePassword, avatarMediaId, gymId } =
      req.user!;
    const avatarUrl = await avatarUrlFor(avatarMediaId, env.mediaPublicBase);
    res.json(
      authSessionSchema.parse({
        user: { id, firstName, email, phone, avatarUrl, role, gym: await gymRefFor(gymId) },
        mustChangePassword,
      }),
    );
  });

  // The signed-in user sets or updates their own contact number.
  router.patch('/me', requireAuth(env), async (req, res) => {
    const { phone } = updatePhoneSchema.parse(req.body);
    const user = await User.findById(req.user!.id).select('+phone');
    if (!user) throw HttpError.unauthorized();
    const before = user.phone ?? null;
    try {
      user.phone = phone;
      await user.save();
    } catch (err) {
      if ((err as { code?: number }).code === 11000) {
        throw HttpError.conflict('That mobile number is already in use');
      }
      throw err;
    }
    // Audit rows hold only the last four digits, so the log never needs to be treated as PII.
    const mask = (v: string | null) => (v ? `******${v.slice(-4)}` : null);
    await audit({
      actorId: user.id,
      action: 'user.update_phone',
      entity: 'user',
      entityId: user.id,
      before: { phone: mask(before) },
      after: { phone: mask(phone) },
    });
    const { id, firstName, email, role, mustChangePassword } = user;
    const avatarUrl = await avatarUrlFor(user.avatarMediaId, env.mediaPublicBase);
    res.json(
      authSessionSchema.parse({
        user: { id, firstName, email, phone, avatarUrl, role, gym: await gymRefFor(user.gymId) },
        mustChangePassword,
      }),
    );
  });

  router.post(
    '/change-password',
    requireAuth(env, { allowPasswordChange: true }),
    async (req, res) => {
      const { currentPassword, newPassword } = changePasswordSchema.parse(req.body);
      const user = await User.findById(req.user!.id).select('+passwordHash +phone');
      if (!user || !user.passwordHash) throw HttpError.unauthorized();
      if (!(await verifyPassword(user.passwordHash, currentPassword))) {
        throw HttpError.badRequest('Current password is incorrect');
      }
      assertAcceptableNewPassword(newPassword, user, currentPassword);

      const before = { mustChangePassword: user.mustChangePassword };
      user.passwordHash = await hashPassword(newPassword);
      user.mustChangePassword = false;
      user.tokenVersion += 1; // signs out every other session
      await user.save();
      await audit({
        actorId: user.id,
        action: 'user.change_password',
        entity: 'user',
        entityId: user.id,
        before,
        after: { mustChangePassword: false },
      });
      res.json(await startSession(env, req, res, user));
    },
  );

  // Native apps: a short-lived token for image URLs, since an <img> cannot send the bearer session.
  router.get('/media-token', requireAuth(env, { allowPasswordChange: true }), async (req, res) => {
    const { token, expiresAt } = await signMediaToken(env, req.user!.id);
    res.setHeader('Cache-Control', 'no-store');
    res.json(mediaTokenSchema.parse({ token, expiresAt: expiresAt.toISOString() }));
  });

  router.post('/logout', (_req, res) => {
    const { maxAge: _maxAge, ...clearOptions } = sessionCookieOptions(env);
    res.clearCookie(SESSION_COOKIE, clearOptions);
    res.clearCookie(CSRF_COOKIE, csrfCookieOptions(env));
    res.json({ ok: true });
  });

  return router;
}
