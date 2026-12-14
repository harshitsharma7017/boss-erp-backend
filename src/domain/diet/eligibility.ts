import type { DietAiIneligibleReason } from '../../contract';
import { ageOn } from '../buddy/eligibility';

export type DietAiEligibility = { ok: true } | { ok: false; reason: DietAiIneligibleReason };

/** Photo estimates are for members 18 and over by the staff-entered date of birth. Manual logging has no age rule. */
export function dietAiEligibility(
  u: { dateOfBirth?: Date | null },
  todayIst: string,
): DietAiEligibility {
  if (!u.dateOfBirth) return { ok: false, reason: 'age_unknown' };
  if (ageOn(u.dateOfBirth, todayIst) < 18) return { ok: false, reason: 'under_18' };
  return { ok: true };
}
