import type { BuddyGoal, BuddyWorkoutType } from '../../contract';
import { formatSlot12h } from './slots';

export type BuddyReasonCode =
  'same_slot' | 'adjacent_slot' | 'same_goal' | 'same_level' | 'adjacent_level' | 'same_workout';

export interface BuddyReason {
  code: BuddyReasonCode;
  slot?: string;
  goal?: BuddyGoal;
  workoutType?: BuddyWorkoutType;
}

const words = (s: string) => s.replace(/_/g, ' ');

/** English reason text. Never reveals the actual level. */
export function reasonText(r: BuddyReason): string {
  switch (r.code) {
    case 'same_slot':
      return `Same ${formatSlot12h(r.slot!)} slot`;
    case 'adjacent_slot':
      return `Close slot: ${formatSlot12h(r.slot!)}`;
    case 'same_goal':
      return `Same goal: ${words(r.goal!)}`;
    case 'same_level':
    case 'adjacent_level':
      return 'Similar level';
    case 'same_workout':
      return `Same workout type: ${words(r.workoutType!)}`;
  }
}
