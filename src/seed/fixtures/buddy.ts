import type { Types } from 'mongoose';
import { KIND, oid } from './ids';
import { byKey } from './users';

export interface BuddyProfileFixture {
  _id: Types.ObjectId;
  memberId: Types.ObjectId;
  optedIn: boolean;
  goal: 'muscle_gain' | 'fat_loss' | 'strength' | 'general_fitness';
  usualSlot: string; // "HH:mm"
  workoutType: 'weights' | 'cardio' | 'functional' | 'yoga';
  level: 'beginner' | 'intermediate' | 'advanced';
  bio: string;
  womenOnly: boolean;
  consentAt: Date;
  consentVersion: string;
}

const p = (
  n: number,
  member: string,
  usualSlot: string,
  goal: BuddyProfileFixture['goal'],
  workoutType: BuddyProfileFixture['workoutType'],
  level: BuddyProfileFixture['level'],
  bio: string,
  womenOnly = false,
): BuddyProfileFixture => ({
  _id: oid(KIND.buddyProfile, n),
  memberId: byKey(member)._id,
  optedIn: true,
  goal,
  usualSlot,
  workoutType,
  level,
  bio,
  womenOnly,
  consentAt: new Date('2026-12-01T00:00:00Z'),
  consentVersion: 'buddy-v1',
});

export const BUDDY_PROFILES: BuddyProfileFixture[] = [
  p(
    1,
    'aarav',
    '18:30',
    'muscle_gain',
    'weights',
    'intermediate',
    'Push pull legs, always up for a spot.',
  ),
  p(
    2,
    'diya',
    '06:30',
    'fat_loss',
    'cardio',
    'beginner',
    'Early mornings, building a habit.',
    true,
  ),
  p(3, 'kabir', '18:30', 'muscle_gain', 'weights', 'intermediate', 'Powerlifting basics.'),
  p(4, 'meera', '06:30', 'fat_loss', 'yoga', 'beginner', 'Yoga and light cardio.', true),
  p(5, 'rohan', '07:00', 'strength', 'cardio', 'advanced', 'Training for a half marathon.'),
  p(6, 'ishaan', '07:00', 'strength', 'cardio', 'intermediate', 'New to the gym.'),
];

/** Rohan blocked Ishaan (they share a slot and goal, so only the block keeps them apart). */
export const BLOCKS = [
  { _id: oid(KIND.block, 1), blockerId: byKey('rohan')._id, blockedId: byKey('ishaan')._id },
];
