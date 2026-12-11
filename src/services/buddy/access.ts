import { buddyEligibility } from '../../domain/buddy';
import { todayIst } from '../../domain/roster-rules';
import { HttpError } from '../../lib/http-error';
import { User } from '../../models/user';
import { loadMe } from './pool';

/** The caller's own record with only the fields the buddy rules need. */
export async function loadSelf(id: string) {
  const u = await User.findById(id, {
    firstName: 1,
    gender: 1,
    dateOfBirth: 1,
    role: 1,
    status: 1,
    womenOnlyVerifiedAt: 1,
    buddyRestrictedAt: 1,
  });
  if (!u) throw HttpError.unauthorized();
  return u;
}

/** My pool entry, or the error the UI maps to a screen (403 buddy_not_eligible, 409 not_opted_in). */
export async function requireOptedIn(id: string, now: Date) {
  const u = await loadSelf(id);
  const elig = buddyEligibility(u, todayIst(now));
  if (!elig.ok) {
    throw new HttpError(403, 'Gym Buddy is not available for you', 'buddy_not_eligible', {
      reason: elig.reason,
    });
  }
  const me = await loadMe(id);
  if (!me) throw new HttpError(409, 'Opt in to Gym Buddy first', 'not_opted_in');
  return me;
}
