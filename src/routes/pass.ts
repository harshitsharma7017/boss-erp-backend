import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import QRCode from 'qrcode';
import { DESK_QR_REFRESH_SECONDS, makeMemberPass } from '../lib/qr';
import { memberPassSchema } from '../contract';
import type { AppContext } from '../context';
import { HttpError } from '../lib/http-error';
import { requireAuth, requireRole } from '../middleware/auth';
import { passRefFor } from '../services/checkins/pass';
import { loadClubSettings } from '../services/club-settings';
import { scanLocationFor } from '../services/gyms/scan-location';

/**
 * The member's own entry pass: a rotating code (30 s steps, accepted for at most 60 s) carrying a random
 * reference that holds no personal data. Member only; 404 when the owner has switched the pass off.
 * Mounted at /members/me/pass.
 */
export function passRouter({ env, clock }: AppContext): Router {
  const router = Router();
  router.use(requireAuth(env), requireRole('member'));
  const limit = rateLimit({
    windowMs: 60_000,
    limit: 10,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req) => req.user!.id,
    message: {
      error: { code: 'rate_limited', message: 'Too many requests, try again in a minute' },
    },
  });

  router.get('/', limit, async (req, res) => {
    if (!(await loadClubSettings()).memberPass) {
      throw new HttpError(404, 'The member pass is not available', 'pass_disabled');
    }
    const passRef = await passRefFor(req.user!.id);
    const { payload, expiresAt } = makeMemberPass(
      env.SCAN_QR_SECRET,
      await scanLocationFor(env.SCAN_LOCATION_ID),
      passRef,
      clock(),
    );
    const svg = await QRCode.toString(payload, {
      type: 'svg',
      margin: 2,
      errorCorrectionLevel: 'M',
    });
    res.setHeader('Cache-Control', 'no-store');
    res.json(
      memberPassSchema.parse({
        payload,
        svg,
        expiresAt: expiresAt.toISOString(),
        refreshAfterSeconds: DESK_QR_REFRESH_SECONDS,
      }),
    );
  });

  return router;
}
