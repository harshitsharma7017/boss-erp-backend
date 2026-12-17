import type { OfferKind } from '../../contract';

export interface OfferWindow {
  active: boolean;
  validFrom: string;
  validTo: string;
  /** Empty means every plan. */
  planIds: string[];
}

/** An offer applies when it is active, in its date window on the sale date, and covers the plan. */
export function offerApplies(o: OfferWindow, planId: string, soldOn: string): boolean {
  if (!o.active || soldOn < o.validFrom || soldOn > o.validTo) return false;
  return o.planIds.length === 0 || o.planIds.includes(planId);
}

/** Percent rounds half up; a flat discount never exceeds the fee. */
export function discountPaise(o: { kind: OfferKind; value: number }, feePaise: number): number {
  if (o.kind === 'percent') return Math.floor((feePaise * o.value + 50) / 100);
  return Math.min(o.value, feePaise);
}
