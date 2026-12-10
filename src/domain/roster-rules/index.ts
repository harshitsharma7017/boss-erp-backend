import type { CoverBlock, Segment } from '../../contract/shifts';
import { coverByDayBlock, type CoverCell, type CoverRuleInput } from './cover';
import { isNearLimit, trainerFlags, type TrainerFlag } from './flags';
import { weeklyMinutes } from './hours';

export * from './time';
export * from './week';
export * from './hours';
export * from './cover';
export * from './flags';
export { COVER_BLOCKS, DAY_TYPES } from '../settings';

export interface WeekEntry {
  trainerId: string;
  date: string;
  shiftCode: string;
  segments: Segment[];
}

export type WeekFlag =
  | ({ type: 'SHORT_COVER' } & Pick<CoverCell, 'date' | 'block' | 'required' | 'onFloor'>)
  | TrainerFlag;

export interface WeekComputation {
  trainers: { trainerId: string; minutes: number; nearLimit: boolean }[];
  cover: CoverCell[];
  flags: WeekFlag[];
}

/** Runs hours, cover and flags for one week. Pure: callers load the data. */
export function computeWeek(input: {
  dates: string[];
  trainerIds: string[];
  entries: WeekEntry[];
  blocks: Record<CoverBlock, Segment>;
  coverRules: CoverRuleInput[];
}): WeekComputation {
  const cover = coverByDayBlock(input);
  const flags: WeekFlag[] = cover
    .filter((c) => c.short)
    .map(({ date, block, required, onFloor }) => ({
      type: 'SHORT_COVER' as const,
      date,
      block,
      required,
      onFloor,
    }));
  const trainers = input.trainerIds.map((trainerId) => {
    const entries = input.entries.filter((e) => e.trainerId === trainerId);
    const minutes = weeklyMinutes(entries);
    flags.push(...trainerFlags({ trainerId, dates: input.dates, entries, minutes }));
    return { trainerId, minutes, nearLimit: isNearLimit(minutes) };
  });
  return { trainers, cover, flags };
}
