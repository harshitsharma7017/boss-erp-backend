import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import { otpRequestSchema, otpVerifySchema, publicUserSchema } from '@boss/shared';
import type { Env } from '../config/env';
import { HttpError } from '../lib/http-error';
import type { OtpSender } from '../lib/otp-sender';
import { SESSION_COOKIE, sessionCookieOptions, signSession } from '../lib/session';
import { requireAuth } from '../middleware/auth';
import { CSRF_COOKIE, csrfCookieOptions, setCsrfCookie } from '../middleware/csrf';
import { OTP_MAX_ATTEMPTS, Otp } from '../models/otp';
import { User } from '../models/user';

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

function hashesMatch(a: string, b: string): boolean {
  return timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

export function authRouter(env: Env, otpSender: OtpSender): Router {
  const router = Router();

  // Same response whether or not the phone belongs to a user, so numbers cannot be probed.
  router.post('/otp/request', async (req, res) => {
    const { phone } = otpRequestSchema.parse(req.body);
    const user = await User.findOne({ phone, status: 'active' }).select('_id');
    if (user) {
      const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
      await Otp.findOneAndUpdate(
        { phone },
        { codeHash: sha256(code), attempts: 0, createdAt: new Date() },
        { upsert: true },
      );
      await otpSender.send(phone, code);
    }
    res.json({ ok: true });
  });

  router.post('/otp/verify', async (req, res) => {
    const { phone, code } = otpVerifySchema.parse(req.body);
    const invalid = () => HttpError.unauthorized('Invalid or expired code');

    const user = await User.findOne({ phone });
    if (!user || user.status !== 'active') throw invalid();

    const devCodeOk =
      env.NODE_ENV !== 'production' && !!env.OTP_DEV_CODE && code === env.OTP_DEV_CODE;
    if (!devCodeOk) {
      // Atomically count the attempt; once 5 are used even the right code is refused.
      const otp = await Otp.findOneAndUpdate(
        { phone, attempts: { $lt: OTP_MAX_ATTEMPTS } },
        { $inc: { attempts: 1 } },
      );
      if (!otp || !hashesMatch(otp.codeHash, sha256(code))) throw invalid();
    }
    await Otp.deleteOne({ phone });

    const token = await signSession(env, { id: user.id, role: user.role });
    res.cookie(SESSION_COOKIE, token, sessionCookieOptions(env));
    setCsrfCookie(res, env);
    res.json({
      user: publicUserSchema.parse({ id: user.id, firstName: user.firstName, role: user.role }),
    });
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

  router.get('/me', requireAuth(env), (req, res) => {
    const { id, firstName, role } = req.user!;
    res.json({ user: publicUserSchema.parse({ id, firstName, role }) });
  });

  router.post('/logout', (_req, res) => {
    const { maxAge: _maxAge, ...clearOptions } = sessionCookieOptions(env);
    res.clearCookie(SESSION_COOKIE, clearOptions);
    res.clearCookie(CSRF_COOKIE, csrfCookieOptions(env));
    res.json({ ok: true });
  });

  return router;
}
