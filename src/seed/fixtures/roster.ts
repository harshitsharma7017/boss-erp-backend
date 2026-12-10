import { DEFAULT_SETTINGS } from '../../domain/settings';
import { weekDates, currentWeekStart } from '../../domain/roster-rules';
import {
  DEFAULT_SHIFT_SEGMENTS,
  SHIFT_CODES,
  SHIFT_NAMES,
  type RosterEntryCode,
  type Segment,
  type ShiftCode,
} from '../../contract';
import type { Types } from 'mongoose';
import { KIND, oid } from './ids';
import { byKey } from './users';

export interface ShiftTypeFixture {
  _id: Types.ObjectId;
  code: ShiftCode;
  name: string;
  segments: Segment[];
  active: boolean;
}

export const SHIFT_TYPES: ShiftTypeFixture[] = SHIFT_CODES.map((code, i) => ({
  _id: oid(KIND.shiftType, i + 1),
  code,
  name: SHIFT_NAMES[code],
  segments: DEFAULT_SHIFT_SEGMENTS[code],
  active: true,
}));

const shiftId = (code: ShiftCode) => SHIFT_TYPES.find((s) => s.code === code)!._id;

export const COVER_RULES = (['MORNING', 'EVENING'] as const).flatMap((block, i) =>
  (['WEEKDAY', 'SUNDAY'] as const).map((dayType, j) => ({
    _id: oid(KIND.coverRule, i * 2 + j + 1),
    block,
    dayType,
    requiredCount: DEFAULT_SETTINGS.coverRequired[dayType],
  })),
);

export const SETTINGS = {
  key: 'default',
  blocks: DEFAULT_SETTINGS.blocks,
  graceMinutes: DEFAULT_SETTINGS.graceMinutes,
  weekStartsOn: DEFAULT_SETTINGS.weekStartsOn,
  timezone: DEFAULT_SETTINGS.timezone,
};

export interface RosterEntryFixture {
  _id: Types.ObjectId;
  trainerId: Types.ObjectId;
  date: string; // calendar day "YYYY-MM-DD" in Asia/Kolkata
  shiftCode: RosterEntryCode;
  /** null for CUSTOM entries. */
  shiftTypeId: Types.ObjectId | null;
  /** Snapshot taken when the entry is written, so editing a shift type never changes it. */
  segments: Segment[];
  note: string | null;
  updatedBy: Types.ObjectId;
}

type Day = ShiftCode | Segment[];
const seg = (start: string, end: string): Segment[] => [{ start, end }];

// Mon..Sun per trainer. A day is a shift code, or custom segments (a CUSTOM entry).
const PLAN: Record<string, Day[]> = {
  // A: 4 x 8 h + 2 x 9 h = 50 h, Sunday Off. CUSTOM segments on the six working days.
  trainerA: [
    seg('06:00', '14:00'),
    seg('06:00', '14:00'),
    seg('06:00', '14:00'),
    seg('06:00', '14:00'),
    seg('06:00', '15:00'),
    seg('06:00', '15:00'),
    'OFF',
  ],
  // B: 7 x 6 h = 42 h, no Off day.
  trainerB: ['MORNING', 'MORNING', 'MORNING', 'EVENING', 'EVENING', 'EVENING', 'EVENING'],
  // C: 7 Splits x 8 h = 56 h (over 48, no Off).
  trainerC: Array<Day>(7).fill('SPLIT'),
  // D: 6+6+0+6+6+8+8 = 40 h
  trainerD: ['MORNING', 'MORNING', 'OFF', 'EVENING', 'EVENING', 'SPLIT', 'SPLIT'],
  // E: 0+6*6 = 36 h
  trainerE: ['OFF', 'EVENING', 'EVENING', 'MORNING', 'MORNING', 'MORNING', 'MORNING'],
};

export function buildRosterEntries(now: Date): RosterEntryFixture[] {
  const dates = weekDates(currentWeekStart(now));
  const owner = byKey('owner')._id;
  let n = 0;
  return Object.entries(PLAN).flatMap(([key, days]) =>
    days.map((day, i) => {
      const custom = Array.isArray(day);
      return {
        _id: oid(KIND.roster, ++n),
        trainerId: byKey(key)._id,
        date: dates[i]!,
        shiftCode: custom ? 'CUSTOM' : day,
        shiftTypeId: custom ? null : shiftId(day),
        segments: custom ? day : DEFAULT_SHIFT_SEGMENTS[day],
        note: null,
        updatedBy: owner,
      } satisfies RosterEntryFixture;
    }),
  );
}
