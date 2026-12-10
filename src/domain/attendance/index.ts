import type { Segment } from '../../contract';

/** IST is a fixed +05:30 with no daylight saving. */
export function istInstant(date: string, time: string): Date {
  return new Date(`${date}T${time}:00+05:30`);
}

const MIN_MS = 60_000;

export type ScanClassification =
  | { kind: 'match'; segment: number; status: 'on_time' | 'late'; lateMinutes: number }
  | { kind: 'outside_window' }
  | { kind: 'no_segments' };

/**
 * Which segment a scan belongs to. A segment's scan window is [start - windowBeforeMin, end);
 * the earliest segment whose window contains the scan wins. On time means scannedAt <= start + grace.
 */
export function classifyScan(input: {
  date: string;
  segments: Segment[];
  scannedAt: Date;
  graceMinutes: number;
  windowBeforeMin?: number;
}): ScanClassification {
  const { date, segments, scannedAt, graceMinutes, windowBeforeMin = 60 } = input;
  if (segments.length === 0) return { kind: 'no_segments' };
  const t = scannedAt.getTime();
  for (const [segment, seg] of segments.entries()) {
    const start = istInstant(date, seg.start).getTime();
    const end = istInstant(date, seg.end).getTime();
    if (t < start - windowBeforeMin * MIN_MS || t >= end) continue;
    if (t <= start + graceMinutes * MIN_MS) {
      return { kind: 'match', segment, status: 'on_time', lateMinutes: 0 };
    }
    return { kind: 'match', segment, status: 'late', lateMinutes: Math.ceil((t - start) / MIN_MS) };
  }
  return { kind: 'outside_window' };
}

export interface MissedCandidate {
  entryId: string;
  trainerId: string;
  date: string;
  segment: number;
  segmentTimes: Segment;
}

/** Every segment that has ended (end <= now) and has no attendance record. */
export function decideMissed(input: {
  entries: { id: string; trainerId: string; date: string; segments: Segment[] }[];
  attendance: { rosterEntryId: string; segment: number }[];
  now: Date;
}): MissedCandidate[] {
  const recorded = new Set(input.attendance.map((a) => `${a.rosterEntryId}:${a.segment}`));
  const out: MissedCandidate[] = [];
  for (const e of input.entries) {
    for (const [segment, seg] of e.segments.entries()) {
      if (istInstant(e.date, seg.end).getTime() > input.now.getTime()) continue;
      if (recorded.has(`${e.id}:${segment}`)) continue;
      out.push({ entryId: e.id, trainerId: e.trainerId, date: e.date, segment, segmentTimes: seg });
    }
  }
  return out;
}
