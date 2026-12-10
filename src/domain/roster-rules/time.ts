import type { Segment } from '../../contract/shifts';

/** "HH:mm" to minutes since midnight. */
export const toMinutes = (t: string): number => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

export const segmentMinutes = (s: Segment): number => toMinutes(s.end) - toMinutes(s.start);

/** Strict overlap: a segment that only touches a block boundary does not count. */
export const overlaps = (seg: Segment, block: Segment): boolean =>
  toMinutes(seg.start) < toMinutes(block.end) && toMinutes(seg.end) > toMinutes(block.start);
