import { Router } from 'express';
import mongoose, { isValidObjectId, Types, type ClientSession } from 'mongoose';
import {
  approveRequestRequestSchema,
  approveRequestResponseSchema,
  createRequestRequestSchema,
  declineRequestRequestSchema,
  requestDtoSchema,
  requestStatusSchema,
  type EntryChange,
  type EntrySnap,
  type RequestDto,
} from '../contract';
import type { AppContext } from '../context';
import { applyRequest, type DayEntry } from '../domain/requests/apply';
import { computeImpact } from '../domain/requests/impact';
import { addDays, todayIst, weekStartOf } from '../domain/roster-rules';
import { audit } from '../lib/audit';
import { HttpError } from '../lib/http-error';
import { requireAuth, requireRole } from '../middleware/auth';
import { Request } from '../models/request';
import { RosterEntry } from '../models/roster-entry';
import { ShiftType } from '../models/shift-type';
import { User } from '../models/user';
import { buildWeek, loadWeekInput, plainSegments } from '../services/roster-week';

type RequestDoc = InstanceType<typeof Request>;

const MAX_DAYS_AHEAD = 90;
const isDuplicateKey = (err: unknown) => (err as { code?: number }).code === 11000;
const notFound = () => new HttpError(404, 'Request not found', 'request_not_found');
const notPending = () => new HttpError(409, 'Request is not pending', 'request_not_pending');

async function toDtos(docs: RequestDoc[]): Promise<RequestDto[]> {
  const ids = [...new Set(docs.flatMap((d) => [d.trainerId, d.swapWithId]).filter(Boolean))];
  const users = await User.find({ _id: { $in: ids } });
  const name = (id: Types.ObjectId | null | undefined) =>
    id ? (users.find((u) => u.id === id.toString())?.firstName ?? '') : null;
  return docs.map((d) =>
    requestDtoSchema.parse({
      id: d.id,
      trainerId: d.trainerId.toString(),
      trainerName: name(d.trainerId),
      type: d.type,
      date: d.date,
      swapWithId: d.swapWithId?.toString() ?? null,
      swapWithName: name(d.swapWithId),
      reason: d.reason,
      status: d.status,
      decidedAt: d.decidedAt ? d.decidedAt.toISOString() : null,
      decisionNote: d.decisionNote ?? null,
      createdAt: d.createdAt.toISOString(),
    }),
  );
}

const oneDto = async (doc: RequestDoc) => (await toDtos([doc]))[0]!;

const parseStatus = (raw: unknown) => {
  if (raw === undefined) return undefined;
  const parsed = requestStatusSchema.safeParse(raw);
  if (!parsed.success) throw new HttpError(400, 'Invalid status', 'validation_error');
  return parsed.data;
};

async function loadRequest(id: unknown, session?: ClientSession) {
  if (typeof id !== 'string' || !isValidObjectId(id)) throw notFound();
  const doc = await Request.findById(id).session(session ?? null);
  if (!doc) throw notFound();
  return doc;
}

/** The partner must be an active trainer and not the requester. */
async function requirePartner(partnerId: string, requesterId: string) {
  if (partnerId === requesterId) {
    throw new HttpError(400, 'You cannot swap with yourself', 'swap_with_self');
  }
  const partner = isValidObjectId(partnerId)
    ? await User.findOne({ _id: partnerId, role: 'trainer', status: 'active' })
    : null;
  if (!partner) throw new HttpError(400, 'Choose an active trainer', 'invalid_partner');
}

const snapOf = (e: {
  shiftCode: string;
  shiftTypeId?: Types.ObjectId | null;
  segments: { start?: string | null; end?: string | null }[];
  note?: string | null;
}): EntrySnap => ({
  shiftCode: e.shiftCode as EntrySnap['shiftCode'],
  shiftTypeId: e.shiftTypeId?.toString() ?? null,
  segments: plainSegments(e.segments),
  note: e.note ?? null,
});

/** The changes a request would make to the roster as it is now, plus the impact on the week. */
async function planRequest(request: RequestDoc, partnerId: string | null, session?: ClientSession) {
  if (request.type === 'swap' && !partnerId) {
    throw new HttpError(400, 'Choose who to swap with', 'swap_partner_required');
  }
  const requesterId = request.trainerId.toString();
  if (partnerId) await requirePartner(partnerId, requesterId);
  const week = await loadWeekInput(weekStartOf(request.date), session);
  const off = await ShiftType.findOne({ code: 'OFF' }).session(session ?? null);
  if (!off) throw new HttpError(500, 'Shift types are not initialised', 'internal');
  const entries: DayEntry[] = week.entryDocs
    .filter((e) => e.date === request.date)
    .map((e) => ({ trainerId: e.trainerId.toString(), date: e.date, ...snapOf(e) }));
  const changes = applyRequest({
    type: request.type,
    requesterId,
    partnerId,
    date: request.date,
    entries,
    offShift: snapOf({ shiftCode: 'OFF', shiftTypeId: off._id, segments: [], note: null }),
  });
  return { changes, impact: computeImpact(week, changes, request.date) };
}

export function requestsRouter({ env, notifier, clock }: AppContext): Router {
  const router = Router();
  router.use(requireAuth(env));

  // Trainer endpoints. Fixed paths come before /:id.
  router.get('/partners', requireRole('trainer'), async (req, res) => {
    const trainers = await User.find({
      role: 'trainer',
      status: 'active',
      _id: { $ne: req.user!.id },
    }).sort({ firstName: 1 });
    res.json({ trainers: trainers.map((t) => ({ id: t.id, firstName: t.firstName })) });
  });

  router.get('/mine', requireRole('trainer'), async (req, res) => {
    const status = parseStatus(req.query.status);
    const docs = await Request.find({
      trainerId: req.user!.id,
      ...(status ? { status } : {}),
    }).sort({ createdAt: -1 });
    res.json({ requests: await toDtos(docs) });
  });

  router.post('/', requireRole('trainer'), async (req, res) => {
    const input = createRequestRequestSchema.parse(req.body);
    const today = todayIst(clock());
    if (input.date < today) throw new HttpError(400, 'Date is in the past', 'date_in_past');
    if (input.date > addDays(today, MAX_DAYS_AHEAD)) {
      throw new HttpError(400, 'Date is too far ahead', 'date_too_far');
    }
    const trainerId = req.user!.id;
    if (input.swapWithId) await requirePartner(input.swapWithId, trainerId);
    const dup = () =>
      new HttpError(
        409,
        'You already have a pending request for that day',
        'duplicate_pending_request',
      );
    if (await Request.exists({ trainerId, date: input.date, status: 'pending' })) throw dup();
    let doc: RequestDoc;
    try {
      doc = await Request.create({
        trainerId,
        type: input.type,
        date: input.date,
        swapWithId: input.swapWithId ?? null,
        reason: input.reason,
      });
    } catch (err) {
      throw isDuplicateKey(err) ? dup() : err;
    }
    res.status(201).json({ request: await oneDto(doc) });
  });

  router.post('/:id/cancel', requireRole('trainer'), async (req, res) => {
    const request = await loadRequest(req.params.id);
    if (request.trainerId.toString() !== req.user!.id) throw notFound();
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        const updated = await Request.findOneAndUpdate(
          { _id: request._id, trainerId: req.user!.id, status: 'pending' },
          { $set: { status: 'cancelled' } },
          { returnDocument: 'after', session },
        );
        if (!updated) throw notPending();
        await audit(
          {
            actorId: req.user!.id,
            action: 'request.cancel',
            entity: 'request',
            entityId: updated.id,
            before: { status: 'pending' },
            after: { status: 'cancelled' },
          },
          { session },
        );
      });
    } finally {
      await session.endSession();
    }
    res.json({ request: await oneDto((await Request.findById(request._id))!) });
  });

  // Owner endpoints.
  router.get('/', requireRole('owner'), async (req, res) => {
    const status = parseStatus(req.query.status) ?? 'pending';
    const docs = await Request.find({ status }).sort({ createdAt: 1 });
    res.json({ requests: await toDtos(docs) });
  });

  router.get('/:id/preview', requireRole('owner'), async (req, res) => {
    const request = await loadRequest(req.params.id);
    if (request.status !== 'pending') throw notPending();
    const partner =
      typeof req.query.swapWithId === 'string' && req.query.swapWithId
        ? req.query.swapWithId
        : (request.swapWithId?.toString() ?? null);
    const { impact } = await planRequest(request, request.type === 'swap' ? partner : null);
    res.json(impact);
  });

  router.post('/:id/approve', requireRole('owner'), async (req, res) => {
    const input = approveRequestRequestSchema.parse(req.body ?? {});
    const first = await loadRequest(req.params.id);
    if (first.status !== 'pending') throw notPending();
    if (first.date < todayIst(clock())) {
      throw new HttpError(409, 'That day has passed', 'request_date_passed');
    }
    const partnerId =
      first.type === 'swap' ? (input.swapWithId ?? first.swapWithId?.toString() ?? null) : null;
    const requesterId = first.trainerId.toString();

    let notifyIds: string[] = [];
    let impact!: ReturnType<typeof computeImpact>;
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        notifyIds = [];
        // Claim the request first: a second approval finds it no longer pending.
        const claimed = await Request.findOneAndUpdate(
          { _id: first._id, status: 'pending' },
          {
            $set: {
              status: 'approved',
              decidedBy: req.user!.id,
              decidedAt: clock(),
              decisionNote: input.note ?? null,
              swapWithId: partnerId,
            },
          },
          { returnDocument: 'after', session },
        );
        if (!claimed) throw notPending();
        const plan = await planRequest(claimed, partnerId, session);
        impact = plan.impact;
        for (const c of plan.changes) {
          await writeChange(c, req.user!.id, session);
        }
        claimed.set('appliedChanges', plan.changes);
        await claimed.save({ session });
        await audit(
          {
            actorId: req.user!.id,
            action: 'request.approve',
            entity: 'request',
            entityId: claimed.id,
            before: { status: 'pending' },
            after: { status: 'approved', note: input.note ?? null, changes: plan.changes },
          },
          { session },
        );
        const decision = {
          requestId: claimed.id as string,
          requestType: claimed.type,
          date: claimed.date,
          note: input.note ?? null,
        };
        notifyIds.push(
          ...(await notifier.notify([requesterId], 'request_approved', decision, { session })),
        );
        const partnerChange = plan.changes.find((c) => c.trainerId === partnerId);
        if (partnerId && partnerChange) {
          notifyIds.push(
            ...(await notifier.notify(
              [partnerId],
              'shift_changed',
              {
                cause: 'request',
                date: claimed.date,
                shiftCode: partnerChange.after?.shiftCode ?? null,
                segments: partnerChange.after?.segments ?? [],
              },
              { session },
            )),
          );
        }
      });
    } finally {
      await session.endSession();
    }
    await notifier.dispatch(notifyIds);
    const request = (await Request.findById(first._id))!;
    res.json(
      approveRequestResponseSchema.parse({
        request: await oneDto(request),
        week: await buildWeek(weekStartOf(request.date)),
        impact,
      }),
    );
  });

  router.post('/:id/decline', requireRole('owner'), async (req, res) => {
    const input = declineRequestRequestSchema.parse(req.body ?? {});
    const first = await loadRequest(req.params.id);
    let notifyIds: string[] = [];
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        notifyIds = [];
        const declined = await Request.findOneAndUpdate(
          { _id: first._id, status: 'pending' },
          {
            $set: {
              status: 'declined',
              decidedBy: req.user!.id,
              decidedAt: clock(),
              decisionNote: input.note ?? null,
            },
          },
          { returnDocument: 'after', session },
        );
        if (!declined) throw notPending();
        await audit(
          {
            actorId: req.user!.id,
            action: 'request.decline',
            entity: 'request',
            entityId: declined.id,
            before: { status: 'pending' },
            after: { status: 'declined', note: input.note ?? null },
          },
          { session },
        );
        notifyIds = await notifier.notify(
          [declined.trainerId.toString()],
          'request_declined',
          {
            requestId: declined.id,
            requestType: declined.type,
            date: declined.date,
            note: input.note ?? null,
          },
          { session },
        );
      });
    } finally {
      await session.endSession();
    }
    await notifier.dispatch(notifyIds);
    res.json({ request: await oneDto((await Request.findById(first._id))!) });
  });

  return router;
}

/** Writes one roster change (upsert or delete) and audits it like an owner edit. */
async function writeChange(c: EntryChange, actorId: string, session: ClientSession) {
  const filter = { trainerId: c.trainerId, date: c.date };
  if (c.after === null) {
    const before = await RosterEntry.findOneAndDelete(filter, { session });
    if (before) {
      await audit(
        {
          actorId,
          action: 'roster.entry.delete',
          entity: 'rosterEntry',
          entityId: before.id,
          before: c.before,
          after: null,
        },
        { session },
      );
    }
    return;
  }
  const doc = await RosterEntry.findOneAndUpdate(
    filter,
    {
      $set: {
        shiftCode: c.after.shiftCode,
        shiftTypeId: c.after.shiftTypeId,
        segments: c.after.segments,
        note: c.after.note,
        updatedBy: actorId,
      },
    },
    { upsert: true, returnDocument: 'after', session, setDefaultsOnInsert: true },
  );
  await audit(
    {
      actorId,
      action: 'roster.entry.update',
      entity: 'rosterEntry',
      entityId: doc!.id,
      before: c.before,
      after: c.after,
    },
    { session },
  );
}
