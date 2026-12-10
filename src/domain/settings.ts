import type { Segment } from '../contract/shifts';

export const TIMEZONE = 'Asia/Kolkata';

export const COVER_BLOCKS = ['MORNING', 'EVENING'] as const;
export type CoverBlock = (typeof COVER_BLOCKS)[number];

export const DAY_TYPES = ['WEEKDAY', 'SUNDAY'] as const;
export type DayType = (typeof DAY_TYPES)[number];

/** Defaults stored in the `settings` collection and editable by the owner (Sprint 1). */
export const DEFAULT_SETTINGS = {
  blocks: {
    MORNING: { start: '06:00', end: '12:00' } satisfies Segment,
    EVENING: { start: '16:00', end: '22:00' } satisfies Segment,
  },
  graceMinutes: 0,
  weekStartsOn: 'MONDAY',
  timezone: TIMEZONE,
  /** Saturday uses the weekday rule (decision log). */
  coverRequired: { WEEKDAY: 3, SUNDAY: 2 } satisfies Record<DayType, number>,
} as const;
