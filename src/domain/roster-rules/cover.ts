import type { CoverBlock, Segment } from '../../contract/shifts';
import { COVER_BLOCKS } from '../settings';
import { overlaps } from './time';
import { dayTypeOf } from './week';

export interface CoverEntry {
  trainerId: string;
  date: string;
  segments: Segment[];
}

export interface CoverRuleInput {
  block: CoverBlock;
  dayType: 'WEEKDAY' | 'SUNDAY';
  requiredCount: number;
}

export interface CoverCell {
  date: string;
  block: CoverBlock;
  required: number;
  onFloor: number;
  short: boolean;
}

/** One cell per (date, block). A trainer counts once per cell if any segment overlaps the block. */
export function coverByDayBlock(input: {
  dates: string[];
  entries: CoverEntry[];
  blocks: Record<CoverBlock, Segment>;
  coverRules: CoverRuleInput[];
}): CoverCell[] {
  return input.dates.flatMap((date) =>
    COVER_BLOCKS.map((block) => {
      const onFloor = new Set(
        input.entries
          .filter(
            (e) => e.date === date && e.segments.some((s) => overlaps(s, input.blocks[block])),
          )
          .map((e) => e.trainerId),
      ).size;
      const dayType = dayTypeOf(date);
      const required =
        input.coverRules.find((r) => r.block === block && r.dayType === dayType)?.requiredCount ??
        0;
      return { date, block, required, onFloor, short: onFloor < required };
    }),
  );
}
