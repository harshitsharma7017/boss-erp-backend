export interface DueMembership {
  id: string;
  soldOn: string;
  pricePaise: number;
  priorPaidPaise: number;
  voided?: boolean;
}
export interface DuePayment {
  membershipId: string;
  receivedOn: string;
  amountPaise: number;
  voided?: boolean;
}

/** What is still owed on a membership; never negative. */
export function balancePaise(
  m: { pricePaise: number; priorPaidPaise: number },
  paidPaise: number,
): number {
  return Math.max(0, m.pricePaise - m.priorPaidPaise - paidPaise);
}

/**
 * Dues outstanding at the end of `asOf`: each live membership sold on or before it, minus its live
 * payments received on or before it (and any amount paid before the app), floored at 0 per membership.
 */
export function outstandingAt(ms: DueMembership[], ps: DuePayment[], asOf: string): number {
  const paid = new Map<string, number>();
  for (const p of ps) {
    if (p.voided || p.receivedOn > asOf) continue;
    paid.set(p.membershipId, (paid.get(p.membershipId) ?? 0) + p.amountPaise);
  }
  let total = 0;
  for (const m of ms) {
    if (m.voided || m.soldOn > asOf) continue;
    total += balancePaise(m, paid.get(m.id) ?? 0);
  }
  return total;
}
