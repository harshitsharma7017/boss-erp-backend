import {
  BUDDY_LEVELS,
  type BuddyGoal,
  type BuddyLevel,
  type BuddyWorkoutType,
} from '../../contract';
import { MIN_SCORE, SCORE } from './constants';
import { womenOnlyCompatible } from './eligibility';
import type { BuddyReason } from './reasons';
import { slotDistance } from './slots';

export interface MatchProfile {
  goal: BuddyGoal;
  usualSlot: string;
  workoutType: BuddyWorkoutType;
  level: BuddyLevel;
  womenOnly: boolean;
}

export interface PoolMember {
  memberId: string;
  firstName: string;
  profile: MatchProfile;
  gender?: string | null;
  womenOnlyVerified: boolean;
}

export interface Ranked {
  member: PoolMember;
  score: number;
  reasons: BuddyReason[];
  distance: number;
}

const WEIGHT: Record<BuddyReason['code'], number> = {
  same_slot: SCORE.sameSlot,
  same_goal: SCORE.sameGoal,
  same_level: SCORE.sameLevel,
  adjacent_slot: SCORE.adjacentSlot,
  adjacent_level: SCORE.adjacentLevel,
  same_workout: SCORE.sameWorkout,
};

export function scorePair(
  me: MatchProfile,
  other: MatchProfile,
): { score: number; reasons: BuddyReason[] } {
  const reasons: BuddyReason[] = [];
  const dist = slotDistance(me.usualSlot, other.usualSlot);
  if (dist === 0) reasons.push({ code: 'same_slot', slot: other.usualSlot });
  else if (dist === 30) reasons.push({ code: 'adjacent_slot', slot: other.usualSlot });
  if (me.goal === other.goal) reasons.push({ code: 'same_goal', goal: other.goal });
  const step = Math.abs(BUDDY_LEVELS.indexOf(me.level) - BUDDY_LEVELS.indexOf(other.level));
  if (step === 0) reasons.push({ code: 'same_level' });
  else if (step === 1) reasons.push({ code: 'adjacent_level' });
  if (me.workoutType === other.workoutType) {
    reasons.push({ code: 'same_workout', workoutType: other.workoutType });
  }
  reasons.sort((a, b) => WEIGHT[b.code] - WEIGHT[a.code]);
  return { score: reasons.reduce((s, r) => s + WEIGHT[r.code], 0), reasons };
}

/** Eligible candidates, best first: score desc, closer slot, then member id. */
export function rankCandidates(input: {
  me: PoolMember;
  pool: PoolMember[];
  exclusions: Set<string>;
}): Ranked[] {
  const { me, pool, exclusions } = input;
  const out: Ranked[] = [];
  for (const other of pool) {
    if (exclusions.has(other.memberId)) continue;
    if (
      !womenOnlyCompatible(
        {
          gender: me.gender,
          womenOnlyVerified: me.womenOnlyVerified,
          womenOnly: me.profile.womenOnly,
        },
        {
          gender: other.gender,
          womenOnlyVerified: other.womenOnlyVerified,
          womenOnly: other.profile.womenOnly,
        },
      )
    ) {
      continue;
    }
    const { score, reasons } = scorePair(me.profile, other.profile);
    if (score < MIN_SCORE) continue;
    out.push({
      member: other,
      score,
      reasons,
      distance: slotDistance(me.profile.usualSlot, other.profile.usualSlot),
    });
  }
  return out.sort(
    (a, b) =>
      b.score - a.score ||
      a.distance - b.distance ||
      (a.member.memberId < b.member.memberId ? -1 : a.member.memberId > b.member.memberId ? 1 : 0),
  );
}
