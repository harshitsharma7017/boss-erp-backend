import {
  COVER_BLOCKS,
  DAY_TYPES,
  type Segment,
  type CoverBlock,
  type DayType,
} from '../contract/shifts';

export const TIMEZONE = 'Asia/Kolkata';

export { COVER_BLOCKS, DAY_TYPES };
export type { CoverBlock, DayType };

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
