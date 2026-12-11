import { describe, expect, it } from 'vitest';
import {
  ageOn,
  buddyEligibility,
  buildExclusions,
  decideInvite,
  formatSlot12h,
  isBuddySlot,
  rankCandidates,
  reasonText,
  scorePair,
  slotDistance,
  womenOnlyAvailability,
  womenOnlyCompatible,
  type MatchProfile,
  type PoolMember,
} from './index';

const prof = (o: Partial<MatchProfile> = {}): MatchProfile => ({
  goal: 'muscle_gain',
  usualSlot: '18:30',
  workoutType: 'weights',
  level: 'intermediate',
  womenOnly: false,
  ...o,
});
const member = (id: string, p: Partial<MatchProfile> = {}, extra: Partial<PoolMember> = {}) =>
  ({
    memberId: id,
    firstName: id,
    profile: prof(p),
    gender: 'male',
    womenOnlyVerified: false,
    ...extra,
  }) as PoolMember;

describe('slots', () => {
  it('grid, distance and 12-hour labels', () => {
    expect(isBuddySlot('05:00')).toBe(true);
    expect(isBuddySlot('22:00')).toBe(true);
    expect(isBuddySlot('22:30')).toBe(false);
    expect(isBuddySlot('18:15')).toBe(false);
    expect(slotDistance('18:30', '19:00')).toBe(30);
    expect(formatSlot12h('18:30')).toBe('6:30 PM');
    expect(formatSlot12h('05:00')).toBe('5:00 AM');
    expect(formatSlot12h('12:00')).toBe('12:00 PM');
  });
});

describe('18+ eligibility', () => {
  const base = { role: 'member', status: 'active' };
  const dob = new Date('2008-06-15');
  it('ageOn on the 18th birthday and one day either side', () => {
    expect(ageOn(dob, '2026-06-14')).toBe(17);
    expect(ageOn(dob, '2026-06-15')).toBe(18);
    expect(ageOn(dob, '2026-06-16')).toBe(18);
  });
  it('rows', () => {
    expect(buddyEligibility({ ...base, dateOfBirth: dob }, '2026-06-15')).toEqual({ ok: true });
    expect(buddyEligibility({ ...base, dateOfBirth: dob }, '2026-06-14')).toEqual({
      ok: false,
      reason: 'under_18',
    });
    expect(buddyEligibility(base, '2026-06-15')).toEqual({ ok: false, reason: 'age_unknown' });
    expect(buddyEligibility({ role: 'trainer', status: 'active' }, '2026-06-15')).toMatchObject({
      reason: 'not_member',
    });
    expect(
      buddyEligibility({ ...base, dateOfBirth: dob, buddyRestrictedAt: new Date() }, '2027-01-01'),
    ).toEqual({ ok: false, reason: 'restricted' });
  });
});

describe('women-only (B-07)', () => {
  it('availability', () => {
    expect(womenOnlyAvailability({ gender: 'male' }).reason).toBe('not_female');
    expect(womenOnlyAvailability({ gender: 'female' }).reason).toBe('not_verified');
    expect(
      womenOnlyAvailability({ gender: 'female', womenOnlyVerifiedAt: new Date() }).available,
    ).toBe(true);
  });
  it('truth table is symmetric', () => {
    const wo = { gender: 'female', womenOnlyVerified: true, womenOnly: true };
    const woOff = { gender: 'female', womenOnlyVerified: true, womenOnly: false };
    const man = { gender: 'male', womenOnlyVerified: false, womenOnly: false };
    expect(womenOnlyCompatible(wo, wo)).toBe(true);
    expect(womenOnlyCompatible(wo, woOff)).toBe(false);
    expect(womenOnlyCompatible(woOff, wo)).toBe(false);
    expect(womenOnlyCompatible(wo, man)).toBe(false);
    expect(womenOnlyCompatible(man, wo)).toBe(false);
    expect(womenOnlyCompatible(man, woOff)).toBe(true);
    expect(womenOnlyCompatible(wo, { ...wo, womenOnlyVerified: false })).toBe(false);
  });
});

describe('scorePair (B-02)', () => {
  it('everything the same is 100', () => {
    expect(scorePair(prof(), prof()).score).toBe(100);
  });
  it('same slot, goal and level is 90 with the PRD reasons', () => {
    const r = scorePair(prof(), prof({ workoutType: 'yoga' }));
    expect(r.score).toBe(90);
    expect(r.reasons.map(reasonText)).toEqual([
      'Same 6:30 PM slot',
      'Same goal: muscle gain',
      'Similar level',
    ]);
  });
  it('adjacent slot is 15 and adjacent level is 10; far apart scores 0', () => {
    const r = scorePair(
      prof(),
      prof({ usualSlot: '19:00', level: 'advanced', goal: 'fat_loss', workoutType: 'yoga' }),
    );
    expect(r.reasons.map((x) => x.code)).toEqual(['adjacent_slot', 'adjacent_level']);
    expect(r.score).toBe(25);
    expect(reasonText(r.reasons[0]!)).toBe('Close slot: 7:00 PM');
    expect(
      scorePair(
        prof({ level: 'beginner' }),
        prof({ usualSlot: '06:00', level: 'advanced', goal: 'fat_loss', workoutType: 'yoga' }),
      ).score,
    ).toBe(0);
    expect(reasonText({ code: 'same_workout', workoutType: 'weights' })).toBe(
      'Same workout type: weights',
    );
  });
});

describe('rankCandidates', () => {
  const me = member('me');
  it('threshold: 40 is out, 50 is in', () => {
    const beginner = member('me', { level: 'beginner' });
    const sixty = member('a', { goal: 'fat_loss', level: 'beginner', workoutType: 'yoga' });
    const fifty = member('b', { goal: 'fat_loss', level: 'advanced' }); // slot 40 + workout 10
    const forty = member('c', { goal: 'fat_loss', level: 'advanced', workoutType: 'yoga' });
    const got = rankCandidates({
      me: beginner,
      pool: [sixty, fifty, forty],
      exclusions: new Set(),
    });
    expect(got.map((x) => [x.member.memberId, x.score])).toEqual([
      ['a', 60],
      ['b', 50],
    ]);
  });
  it('drops exclusions and women-only mismatches', () => {
    const woman = member('w', { womenOnly: true }, { gender: 'female', womenOnlyVerified: true });
    const got = rankCandidates({
      me,
      pool: [member('x'), member('y'), woman],
      exclusions: new Set(['x']),
    });
    expect(got.map((r) => r.member.memberId)).toEqual(['y']);
  });
  it('ties break on closer slot then member id', () => {
    const got = rankCandidates({
      me,
      pool: [
        member('d', { usualSlot: '19:00' }),
        member('c'),
        member('b'),
        member('e', { usualSlot: '18:30', workoutType: 'yoga' }),
      ],
      exclusions: new Set(),
    });
    expect(got.map((r) => r.member.memberId)).toEqual(['b', 'c', 'e', 'd']);
  });
});

describe('buildExclusions (B-10)', () => {
  const now = new Date('2026-12-11T10:00:00Z');
  const future = new Date(now.getTime() + 3600_000);
  const past = new Date(now.getTime() - 3600_000);
  it('covers me, blocks both ways, live skips, pending invites, matches and decline cooldown', () => {
    const ex = buildExclusions({
      meId: 'me',
      now,
      blocks: [
        { blockerId: 'me', blockedId: 'b1' },
        { blockerId: 'b2', blockedId: 'me' },
        { blockerId: 'x', blockedId: 'y' },
      ],
      skips: [
        { skipperId: 'me', skippedId: 's1', until: future },
        { skipperId: 'me', skippedId: 's2', until: past },
        { skipperId: 'z', skippedId: 'me', until: future },
      ],
      invites: [
        { fromId: 'me', toId: 'i1', status: 'pending', expiresAt: future },
        { fromId: 'i2', toId: 'me', status: 'pending', expiresAt: future },
        { fromId: 'me', toId: 'i3', status: 'pending', expiresAt: past },
        { fromId: 'me', toId: 'd1', status: 'declined', expiresAt: future, respondedAt: past },
        {
          fromId: 'me',
          toId: 'd2',
          status: 'declined',
          expiresAt: future,
          respondedAt: new Date(now.getTime() - 31 * 86_400_000),
        },
        { fromId: 'd3', toId: 'me', status: 'declined', expiresAt: future, respondedAt: past },
      ],
      matches: [
        { aId: 'm1', bId: 'me', status: 'active' },
        { aId: 'm2', bId: 'me', status: 'ended' },
      ],
    });
    expect([...ex].sort()).toEqual(['b1', 'b2', 'd1', 'i1', 'i2', 'm1', 'me', 's1']);
  });
});

describe('decideInvite', () => {
  const now = new Date('2026-12-11T10:00:00Z');
  const ok = {
    now,
    sentLast24h: 0,
    pendingSent: 0,
    existingPending: 'none' as const,
    matched: false,
    declinedByTargetAt: null,
    candidate: {},
  };
  const code = (o: object) => decideInvite({ ...ok, ...o });
  it('table', () => {
    expect(code({})).toEqual({ kind: 'create' });
    expect(code({ candidate: null })).toEqual({ kind: 'error', code: 'candidate_unavailable' });
    expect(code({ matched: true })).toEqual({ kind: 'error', code: 'already_matched' });
    expect(code({ existingPending: 'same' })).toEqual({ kind: 'error', code: 'invite_pending' });
    expect(code({ existingPending: 'reverse', reverseInviteId: 'r1' })).toEqual({
      kind: 'auto_match',
      reverseInviteId: 'r1',
    });
    expect(code({ declinedByTargetAt: new Date(now.getTime() - 86_400_000) })).toEqual({
      kind: 'error',
      code: 'invite_cooldown',
    });
    expect(code({ declinedByTargetAt: new Date(now.getTime() - 31 * 86_400_000) })).toEqual({
      kind: 'create',
    });
    expect(code({ sentLast24h: 10 })).toEqual({ kind: 'error', code: 'invite_limit' });
    expect(code({ sentLast24h: 9 })).toEqual({ kind: 'create' });
    expect(code({ pendingSent: 20 })).toEqual({ kind: 'error', code: 'too_many_pending' });
  });
});
