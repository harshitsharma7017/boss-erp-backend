/** Matching weights (TD-03 §8) and Gym Buddy limits. All defaults are listed in docs/decisions.md. */
export const SCORE = {
  sameSlot: 40,
  adjacentSlot: 15,
  sameGoal: 30,
  sameLevel: 20,
  adjacentLevel: 10,
  sameWorkout: 10,
} as const;
export const MIN_SCORE = 50;

export const SKIP_DAYS = 30;
export const DECLINE_COOLDOWN_DAYS = 30;

export const INVITE_TTL_DAYS = 7;
export const INVITE_DAILY_LIMIT = 10;
export const MAX_PENDING_SENT = 20;

export const REPORT_HOURLY_LIMIT = 5;
export const BLOCK_HOURLY_LIMIT = 20;

export const SESSION_MINUTES = 60;
export const BOOKING_HORIZON_DAYS = 14;
export const MIN_LEAD_MINUTES = 30;
export const SUGGEST_LEAD_MINUTES = 135;
export const MAX_UPCOMING_PER_MATCH = 3;

export const REMINDER_OFFSETS = [
  { kind: '2h', minutes: 120 },
  { kind: '15m', minutes: 15 },
] as const;

export const DAY_MS = 86_400_000;
