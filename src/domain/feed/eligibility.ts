import { ageOn } from '../buddy/eligibility';

export type FeedIneligibleReason = 'not_member' | 'restricted' | 'age_unknown' | 'under_18';
export type FeedEligibility = { ok: true } | { ok: false; reason: FeedIneligibleReason };

export function feedEligibility(
  u: {
    role: string;
    status: string;
    dateOfBirth?: Date | null;
    feedRestrictedAt?: Date | null;
  },
  todayIst: string,
): FeedEligibility {
  if (u.role !== 'member' || u.status !== 'active') return { ok: false, reason: 'not_member' };
  if (u.feedRestrictedAt) return { ok: false, reason: 'restricted' };
  if (!u.dateOfBirth) return { ok: false, reason: 'age_unknown' };
  if (ageOn(u.dateOfBirth, todayIst) < 18) return { ok: false, reason: 'under_18' };
  return { ok: true };
}
