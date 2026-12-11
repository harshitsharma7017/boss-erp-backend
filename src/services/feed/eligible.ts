import type { RequestHandler } from 'express';
import type { AppContext } from '../../context';
import { feedEligibility } from '../../domain/feed/eligibility';
import { todayIst } from '../../domain/roster-rules';
import { HttpError } from '../../lib/http-error';
import { User } from '../../models/user';

/** Eligibility of the signed-in user for Community (member, active, 18+ by staff-entered DOB, not restricted). */
export async function feedEligibilityFor(userId: string, now: Date) {
  const u = await User.findById(userId, {
    role: 1,
    status: 1,
    dateOfBirth: 1,
    feedRestrictedAt: 1,
  }).lean();
  if (!u) return { ok: false as const, reason: 'not_member' as const };
  return feedEligibility(u, todayIst(now));
}

/** 403 feed_not_eligible with the reason. Runs after requireAuth and requireRole('member'). */
export function requireFeedEligible(ctx: Pick<AppContext, 'clock'>): RequestHandler {
  return async (req, _res, next) => {
    const result = await feedEligibilityFor(req.user!.id, ctx.clock());
    if (!result.ok) {
      throw new HttpError(403, 'Community is not available for this account', 'feed_not_eligible', {
        reason: result.reason,
      });
    }
    next();
  };
}
