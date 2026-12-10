import type { EntryChange, EntrySnap, RequestType } from '../../contract';

export type { EntryChange, EntrySnap };

/** One trainer's roster entry for the request date. */
export interface DayEntry extends EntrySnap {
  trainerId: string;
  date: string;
}

const snapOf = (e: DayEntry | undefined): EntrySnap | null =>
  e
    ? { shiftCode: e.shiftCode, shiftTypeId: e.shiftTypeId, segments: e.segments, note: e.note }
    : null;

const same = (a: EntrySnap | null, b: EntrySnap | null) => JSON.stringify(a) === JSON.stringify(b);

export interface ApplyInput {
  type: RequestType;
  requesterId: string;
  partnerId: string | null;
  date: string;
  /** Entries on `date` (any trainer; others are ignored). */
  entries: DayEntry[];
  /** The Off shift type, used as the requester's day for a day-off request. */
  offShift: EntrySnap;
}

/**
 * What a request changes in the roster, as before/after snapshots. A gap (no entry) swaps as a gap.
 * Changes where nothing differs are dropped, so an identical swap returns [].
 */
export function applyRequest(input: ApplyInput): EntryChange[] {
  const { type, requesterId, partnerId, date, entries, offShift } = input;
  const mine = snapOf(entries.find((e) => e.trainerId === requesterId && e.date === date));
  let changes: EntryChange[];
  if (type === 'day_off') {
    changes = [{ trainerId: requesterId, date, before: mine, after: offShift }];
  } else {
    if (!partnerId) throw new Error('A swap needs a partner');
    const theirs = snapOf(entries.find((e) => e.trainerId === partnerId && e.date === date));
    changes = [
      { trainerId: requesterId, date, before: mine, after: theirs },
      { trainerId: partnerId, date, before: theirs, after: mine },
    ];
  }
  return changes.filter((c) => !same(c.before, c.after));
}
