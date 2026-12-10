import { Router } from 'express';
import mongoose, { isValidObjectId } from 'mongoose';
import {
  isoDateSchema,
  myRosterWeekSchema,
  upsertRosterEntryRequestSchema,
  weekStartSchema,
  type Segment,
} from '../contract';
import type { AppContext } from '../context';
import {
  addDays,
  currentWeekStart,
  todayIst,
  weekDates,
  weeklyMinutes,
} from '../domain/roster-rules';
import { audit } from '../lib/audit';
import { HttpError } from '../lib/http-error';
import { requireAuth, requireRole } from '../middleware/auth';
import { RosterEntry } from '../models/roster-entry';
import { ShiftType } from '../models/shift-type';
import { User } from '../models/user';
import { buildWeek, entryDto, plainSegments, type EntryDoc } from '../services/roster-week';

const auditShape = (e: EntryDoc | null) =>
  e && {
    trainerId: e.trainerId.toString(),
    date: e.date,
    shiftCode: e.shiftCode,
    segments: plainSegments(e.segments),
    note: e.note ?? null,
  };

/** The trainer-visible part of an entry: shift code and times (a note alone is not a shift change). */
const sameShift = (a: ReturnType<typeof auditShape>, b: ReturnType<typeof auditShape>) =>
  a?.shiftCode === b?.shiftCode && JSON.stringify(a?.segments) === JSON.stringify(b?.segments);

const trainerNotFound = () => new HttpError(404, 'Trainer not found', 'trainer_not_found');

/** Monday of the week that contains `date`. */
const weekStartOf = (date: string) => {
  const sinceMonday = (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;
  return addDays(date, -sinceMonday);
};

function parseWeek(raw: unknown): string {
  if (raw === undefined) return currentWeekStart();
  const parsed = weekStartSchema.safeParse(raw);
  if (!parsed.success)
    throw new HttpError(400, 'week must be a Monday (YYYY-MM-DD)', 'invalid_week');
  return parsed.data;
}

const isDuplicateKey = (err: unknown) => (err as { code?: number }).code === 11000;

export function rosterRouter({ env, notifier, clock }: AppContext): Router {
  const router = Router();
  router.use(requireAuth(env));

  router.get('/', requireRole('owner', 'admin'), async (req, res) => {
    res.json(await buildWeek(parseWeek(req.query.week)));
  });

  router.get('/me', requireRole('trainer'), async (req, res) => {
    const weekStart = parseWeek(req.query.week);
    const dates = weekDates(weekStart);
    const entries = await RosterEntry.find({ trainerId: req.user!.id, date: { $in: dates } });
    const days = dates.map((date) => {
      const e = entries.find((x) => x.date === date);
      return {
        date,
        shiftCode: e?.shiftCode ?? null,
        segments: e ? plainSegments(e.segments) : [],
        note: e?.note ?? null,
      };
    });
    res.json(myRosterWeekSchema.parse({ weekStart, days, minutes: weeklyMinutes(days) }));
  });

  router.put('/entries', requireRole('owner'), async (req, res) => {
    const input = upsertRosterEntryRequestSchema.parse(req.body);
    if (!isValidObjectId(input.trainerId)) throw trainerNotFound();
    const trainer = await User.findOne({ _id: input.trainerId, role: 'trainer' });
    if (!trainer) throw trainerNotFound();

    let shiftTypeId: unknown = null;
    let segments: Segment[] = input.segments ?? [];
    if (input.shiftCode !== 'CUSTOM') {
      const type = await ShiftType.findOne({ code: input.shiftCode });
      if (!type) throw new HttpError(404, 'Shift type not found', 'shift_type_not_found');
      shiftTypeId = type._id;
      segments = plainSegments(type.segments);
    }

    let notifyIds: string[] = [];
    const write = async () => {
      const session = await mongoose.startSession();
      try {
        let saved!: EntryDoc;
        await session.withTransaction(async () => {
          notifyIds = [];
          const filter = { trainerId: input.trainerId, date: input.date };
          const before = await RosterEntry.findOne(filter).session(session);
          const beforeShape = auditShape(before);
          const doc = await RosterEntry.findOneAndUpdate(
            filter,
            {
              $set: {
                shiftCode: input.shiftCode,
                shiftTypeId,
                segments,
                note: input.note ?? null,
                updatedBy: req.user!.id,
              },
            },
            { upsert: true, returnDocument: 'after', session, setDefaultsOnInsert: true },
          );
          saved = doc!;
          await audit(
            {
              actorId: req.user!.id,
              action: 'roster.entry.update',
              entity: 'rosterEntry',
              entityId: saved.id,
              before: beforeShape,
              after: auditShape(saved),
            },
            { session },
          );
          const changed = !sameShift(beforeShape, auditShape(saved));
          if (changed && input.date >= todayIst(clock())) {
            notifyIds = await notifier.notify(
              [input.trainerId],
              'shift_changed',
              {
                cause: 'roster_edit',
                date: input.date,
                shiftCode: saved.shiftCode,
                segments: plainSegments(saved.segments),
              },
              { session },
            );
          }
        });
        return saved;
      } finally {
        await session.endSession();
      }
    };

    let entry: EntryDoc;
    try {
      entry = await write();
    } catch (err) {
      if (!isDuplicateKey(err)) throw err;
      entry = await write(); // a parallel upsert created it first; retry once as an update
    }
    await notifier.dispatch(notifyIds);
    res.json({ entry: entryDto(entry), week: await buildWeek(weekStartOf(input.date)) });
  });

  router.delete('/entries/:trainerId/:date', requireRole('owner'), async (req, res) => {
    const date = isoDateSchema.parse(req.params.date);
    const { trainerId } = req.params;
    if (!isValidObjectId(trainerId)) throw trainerNotFound();
    let notifyIds: string[] = [];
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        const before = await RosterEntry.findOneAndDelete({ trainerId, date }, { session });
        notifyIds = [];
        if (!before) return; // already unassigned: nothing changed, nothing to audit
        await audit(
          {
            actorId: req.user!.id,
            action: 'roster.entry.delete',
            entity: 'rosterEntry',
            entityId: before.id,
            before: auditShape(before),
            after: null,
          },
          { session },
        );
        if (date >= todayIst(clock())) {
          notifyIds = await notifier.notify(
            [String(trainerId)],
            'shift_changed',
            { cause: 'roster_edit', date, shiftCode: null, segments: [] },
            { session },
          );
        }
      });
    } finally {
      await session.endSession();
    }
    await notifier.dispatch(notifyIds);
    res.json({ week: await buildWeek(weekStartOf(date)) });
  });

  return router;
}
