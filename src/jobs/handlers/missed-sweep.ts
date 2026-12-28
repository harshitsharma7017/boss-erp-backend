import { decideMissed } from '../../domain/attendance';
import { addDays, todayIst } from '../../domain/roster-rules';
import { Attendance } from '../../models/attendance';
import { RosterEntry } from '../../models/roster-entry';
import { plainSegments } from '../../services/roster-week';
import { gymMatch } from '../../models/plugins/gym-scoped';

/**
 * Marks every ended segment with no attendance record as missed, for yesterday and today (IST).
 * Idempotent: the unique (rosterEntryId, segment) key means a second run inserts nothing.
 * Returns how many segments were newly marked.
 */
export async function runMissedSweep(now: Date = new Date()): Promise<number> {
  const today = todayIst(now);
  const dates = [addDays(today, -1), today];
  const entries = await RosterEntry.find({ date: { $in: dates } });
  if (entries.length === 0) return 0;
  const records = await Attendance.find({ rosterEntryId: { $in: entries.map((e) => e._id) } });
  const missed = decideMissed({
    entries: entries.map((e) => ({
      id: e.id,
      trainerId: e.trainerId.toString(),
      date: e.date,
      segments: plainSegments(e.segments),
    })),
    attendance: records.map((r) => ({
      rosterEntryId: r.rosterEntryId.toString(),
      segment: r.segment,
    })),
    now,
  });
  if (missed.length === 0) return 0;
  try {
    const gym = gymMatch(); // bulkWrite skips the gym plugin
    const result = await Attendance.bulkWrite(
      missed.map((m) => ({
        updateOne: {
          filter: { ...gym, rosterEntryId: m.entryId, segment: m.segment },
          update: {
            $setOnInsert: {
              rosterEntryId: m.entryId,
              segment: m.segment,
              trainerId: m.trainerId,
              date: m.date,
              segmentTimes: m.segmentTimes,
              status: 'missed',
              scannedAt: null,
              lateMinutes: 0,
              source: 'system',
            },
          },
          upsert: true,
        },
      })),
      { ordered: false },
    );
    return result.upsertedCount;
  } catch (err) {
    // A scan landed between our read and write: the unique key refused our insert. Count what did insert.
    const e = err as { code?: number; result?: { upsertedCount?: number }; insertedCount?: number };
    if (e.code === 11000 || e.result) return e.result?.upsertedCount ?? 0;
    throw err;
  }
}
