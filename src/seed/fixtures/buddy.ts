import type { Types } from 'mongoose';
import { KIND, oid } from './ids';
import { byKey } from './users';

export interface BuddyProfileFixture {
  _id: Types.ObjectId;
  memberId: Types.ObjectId;
  optedIn: boolean;
  goal: 'muscle_gain' | 'fat_loss' | 'endurance' | 'general_fitness';
  usualSlot: string; // "HH:mm"
  workoutType: 'strength' | 'cardio' | 'hiit' | 'yoga';
  level: 'beginner' | 'intermediate' | 'advanced';
  bio: string;
  womenOnly: boolean;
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
});

export const BUDDY_PROFILES: BuddyProfileFixture[] = [
  p(
    1,
    'aarav',
    '18:30',
    'muscle_gain',
    'strength',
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
  p(3, 'kabir', '18:30', 'muscle_gain', 'strength', 'intermediate', 'Powerlifting basics.'),
  p(4, 'meera', '06:30', 'fat_loss', 'yoga', 'beginner', 'Yoga and light cardio.', true),
  p(5, 'rohan', '07:00', 'endurance', 'cardio', 'advanced', 'Training for a half marathon.'),
  p(6, 'ishaan', '18:00', 'general_fitness', 'hiit', 'beginner', 'New to the gym.'),
];

/** Aarav blocked Kabir (they share a slot, goal and level, so they would otherwise match). */
export const BLOCKS = [
  { _id: oid(KIND.block, 1), blockerId: byKey('aarav')._id, blockedId: byKey('kabir')._id },
];
