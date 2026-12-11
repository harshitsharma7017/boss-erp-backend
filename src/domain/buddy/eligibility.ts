export type IneligibleReason = 'not_member' | 'age_unknown' | 'under_18' | 'restricted';
export type Eligibility = { ok: true } | { ok: false; reason: IneligibleReason };

/** Whole years between the UTC calendar date of dob and todayIst (YYYY-MM-DD). */
export function ageOn(dob: Date, todayIst: string): number {
  const by = dob.getUTCFullYear();
  const bm = dob.getUTCMonth() + 1;
  const bd = dob.getUTCDate();
  const [y, m, d] = todayIst.split('-').map(Number) as [number, number, number];
  let age = y - by;
  if (m < bm || (m === bm && d < bd)) age -= 1;
  return age;
}

export function buddyEligibility(
  u: {
    role: string;
    status: string;
    dateOfBirth?: Date | null;
    buddyRestrictedAt?: Date | null;
  },
  todayIst: string,
): Eligibility {
  if (u.role !== 'member' || u.status !== 'active') return { ok: false, reason: 'not_member' };
  if (u.buddyRestrictedAt) return { ok: false, reason: 'restricted' };
  if (!u.dateOfBirth) return { ok: false, reason: 'age_unknown' };
  if (ageOn(u.dateOfBirth, todayIst) < 18) return { ok: false, reason: 'under_18' };
  return { ok: true };
}

export function womenOnlyAvailability(u: {
  gender?: string | null;
  womenOnlyVerifiedAt?: Date | null;
}): { available: boolean; reason: 'not_female' | 'not_verified' | null } {
  if (u.gender !== 'female') return { available: false, reason: 'not_female' };
  if (!u.womenOnlyVerifiedAt) return { available: false, reason: 'not_verified' };
  return { available: true, reason: null };
}

export interface WomenOnlyParty {
  gender?: string | null;
  womenOnlyVerified: boolean;
  womenOnly: boolean;
}

/** Symmetric: a women-only member only meets verified women-only members, and nobody else meets them. */
export function womenOnlyCompatible(me: WomenOnlyParty, other: WomenOnlyParty): boolean {
  const verifiedWoman = (p: WomenOnlyParty) => p.gender === 'female' && p.womenOnlyVerified;
  if (me.womenOnly) return other.womenOnly && verifiedWoman(other);
  return !other.womenOnly;
}

export interface ExclusionInput {
  meId: string;
  blocks: { blockerId: string; blockedId: string }[];
  skips: { skipperId: string; skippedId: string; until: Date }[];
  invites: {
    fromId: string;
    toId: string;
    status: string;
    expiresAt: Date;
    respondedAt?: Date | null;
  }[];
  matches: { aId: string; bId: string; status: string }[];
  now: Date;
  declineCooldownDays?: number;
}

/** Ids that must never appear as my candidates. */
export function buildExclusions(i: ExclusionInput): Set<string> {
  const out = new Set<string>([i.meId]);
  const other = (a: string, b: string) => (a === i.meId ? b : a);
  const cooldownMs = (i.declineCooldownDays ?? 30) * 86_400_000;
  for (const b of i.blocks) {
    if (b.blockerId === i.meId || b.blockedId === i.meId) out.add(other(b.blockerId, b.blockedId));
  }
  for (const s of i.skips) if (s.skipperId === i.meId && s.until > i.now) out.add(s.skippedId);
  for (const inv of i.invites) {
    if (inv.fromId !== i.meId && inv.toId !== i.meId) continue;
    if (inv.status === 'pending' && inv.expiresAt > i.now) out.add(other(inv.fromId, inv.toId));
    if (
      inv.status === 'declined' &&
      inv.fromId === i.meId &&
      inv.respondedAt &&
      i.now.getTime() - inv.respondedAt.getTime() < cooldownMs
    ) {
      out.add(inv.toId);
    }
  }
  for (const m of i.matches) {
    if (m.status === 'active' && (m.aId === i.meId || m.bId === i.meId))
      out.add(other(m.aId, m.bId));
  }
  return out;
}
