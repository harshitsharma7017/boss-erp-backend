import type { Segment } from '../../contract/shifts';
import { segmentMinutes } from './time';

/** Total scheduled minutes. OFF and gaps have no segments, so they count 0. */
export const weeklyMinutes = (entries: { segments: Segment[] }[]): number =>
  entries.reduce((sum, e) => sum + e.segments.reduce((s, seg) => s + segmentMinutes(seg), 0), 0);
