import type { ClientSession } from 'mongoose';
import { rosterWeekSchema, type RosterWeek, type Segment } from '../contract';
import { computeWeek, weekDates, type WeekEntry } from '../domain/roster-rules';
import { RosterEntry } from '../models/roster-entry';
import { User } from '../models/user';
import { loadSettings } from '../routes/settings';

export type EntryDoc = InstanceType<typeof RosterEntry>;

export const plainSegments = (
  segments: { start?: string | null; end?: string | null }[],
): Segment[] => segments.map((s) => ({ start: s.start!, end: s.end! }));

export const entryDto = (e: EntryDoc) => ({
  id: e.id,
  trainerId: e.trainerId.toString(),
  date: e.date,
  shiftCode: e.shiftCode,
  segments: plainSegments(e.segments),
  note: e.note ?? null,
  updatedAt: e.updatedAt.toISOString(),
});

/** Inputs to computeWeek plus the display data around them. */
export interface WeekInput {
  weekStart: string;
  timezone: string;
  dates: string[];
  trainerIds: string[];
  entries: WeekEntry[];
  blocks: Parameters<typeof computeWeek>[0]['blocks'];
  coverRules: Parameters<typeof computeWeek>[0]['coverRules'];
  trainers: { id: string; firstName: string; active: boolean }[];
  entryDocs: EntryDoc[];
}

/** Loads one week from the database. The preview and the approval both use this loader. */
export async function loadWeekInput(
  weekStart: string,
  session?: ClientSession,
): Promise<WeekInput> {
  const dates = weekDates(weekStart);
  const { settings, coverRules } = await loadSettings(session);
  const entryDocs = await RosterEntry.find({ date: { $in: dates } }).session(session ?? null);
  const withEntries = [...new Set(entryDocs.map((e) => e.trainerId.toString()))];
  const users = await User.find({
    role: 'trainer',
    $or: [{ status: 'active' }, { _id: { $in: withEntries } }],
  })
    .sort({ firstName: 1 })
    .session(session ?? null);
  return {
    weekStart,
    timezone: settings.timezone,
    dates,
    trainerIds: users.map((t) => t.id),
    entries: entryDocs.map((e) => ({
      trainerId: e.trainerId.toString(),
      date: e.date,
      shiftCode: e.shiftCode,
      segments: plainSegments(e.segments),
    })),
    blocks: settings.blocks,
    coverRules,
    trainers: users.map((u) => ({
      id: u.id,
      firstName: u.firstName,
      active: u.status === 'active',
    })),
    entryDocs,
  };
}

export function weekFromInput(input: WeekInput): RosterWeek {
  const computed = computeWeek(input);
  return rosterWeekSchema.parse({
    weekStart: input.weekStart,
    dates: input.dates,
    timezone: input.timezone,
    trainers: computed.trainers.map((t) => {
      const user = input.trainers.find((u) => u.id === t.trainerId)!;
      return { ...t, firstName: user.firstName, active: user.active };
    }),
    entries: input.entryDocs.map(entryDto),
    cover: computed.cover,
    flags: computed.flags,
  });
}

export async function buildWeek(weekStart: string, session?: ClientSession): Promise<RosterWeek> {
  return weekFromInput(await loadWeekInput(weekStart, session));
}
