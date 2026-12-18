import type { CplReason } from '../../contract';

/**
 * COST PER LEAD = Meta spend / Meta leads, in whole paise (rounded half up).
 *
 * There is nothing to divide by without leads, so that is `null` with reason `no_leads` (never a
 * divide by zero, never 0 or Infinity). With leads but no Meta spend entered it is also `null`, with
 * `no_spend`: the owner has not typed the spend in yet, and "0 rupees per lead" would be a false
 * number. Spend entered and leads present: the division, which can be genuinely small but not 0.
 */
export function costPerLead(
  spendPaise: number,
  leads: number,
): { cplPaise: number | null; cplReason: CplReason | null } {
  if (leads <= 0) return { cplPaise: null, cplReason: 'no_leads' };
  if (spendPaise <= 0) return { cplPaise: null, cplReason: 'no_spend' };
  return { cplPaise: Math.round(spendPaise / leads), cplReason: null };
}
