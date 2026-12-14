import mongoose, { isValidObjectId, type ClientSession, type Types } from 'mongoose';
import {
  EVENT_PAGE_SIZE,
  type AdminEvent,
  type CreateEvent,
  type GymEvent,
  type UpdateEvent,
} from '../../contract';
import { istInstant } from '../../domain/attendance';
import { decodeCursor, encodeCursor } from '../../domain/feed/cursor';
import { editBlocked, validateEventInput, type EventRuleCode } from '../../domain/events/rules';
import { audit } from '../../lib/audit';
import { HttpError } from '../../lib/http-error';
import { GymEventModel, type EventRow } from '../../models/event';
import { Media } from '../../models/media';
import { claimMedia, embedMedia } from '../feed/attach';
import { embeddedMediaDto, loadAuthors } from '../feed/dto';

const RULE_MESSAGES: Record<EventRuleCode, [number, string]> = {
  event_time_invalid: [400, 'The event must end after it starts, on the same day'],
  event_in_past: [400, 'The event must start in the future'],
  event_contact_info: [400, 'Events cannot contain contact details'],
  event_cancelled: [409, 'This event is cancelled'],
  event_ended: [409, 'This event has ended'],
};
const ruleError = (code: EventRuleCode) => new HttpError(...RULE_MESSAGES[code], code);
export const eventNotFound = () => new HttpError(404, 'Event not found', 'event_not_found');

export function eventDto(e: EventRow, base: string): GymEvent {
  return {
    id: String(e._id),
    title: e.title,
    description: e.description,
    date: e.date,
    startTime: e.startTime,
    endTime: e.endTime,
    startsAt: e.startsAt.toISOString(),
    endsAt: e.endsAt.toISOString(),
    location: e.location,
    photo: e.photo ? embeddedMediaDto(e.photo, base) : null,
    status: e.status,
  };
}

export async function adminEventDtos(rows: EventRow[], base: string): Promise<AdminEvent[]> {
  const people = await loadAuthors(rows.map((r) => r.createdBy));
  return rows.map((e) => ({
    ...eventDto(e, base),
    createdBy: people.get(String(e.createdBy))!,
    cancelledAt: e.cancelledAt ? e.cancelledAt.toISOString() : null,
    cancelReason: e.cancelReason ?? null,
    updatedAt: e.updatedAt.toISOString(),
  }));
}

/** One page ordered by (startsAt, _id) in `dir`, with an opaque cursor. */
export async function pageEvents(
  filter: Record<string, unknown>,
  dir: 1 | -1,
  cursor: string | undefined,
): Promise<{ rows: EventRow[]; nextCursor: string | null }> {
  const where: Record<string, unknown>[] = [filter];
  if (cursor !== undefined) {
    const c = decodeCursor(cursor);
    if (!c) throw new HttpError(400, 'Invalid cursor', 'invalid_cursor');
    const op = dir === 1 ? '$gt' : '$lt';
    where.push({
      $or: [{ startsAt: { [op]: c.createdAt } }, { startsAt: c.createdAt, _id: { [op]: c.id } }],
    });
  }
  const found = (await GymEventModel.find({ $and: where })
    .sort({ startsAt: dir, _id: dir })
    .limit(EVENT_PAGE_SIZE + 1)
    .lean()) as EventRow[];
  const rows = found.slice(0, EVENT_PAGE_SIZE);
  const last = rows[rows.length - 1];
  return {
    rows,
    nextCursor:
      found.length > EVENT_PAGE_SIZE && last
        ? encodeCursor({ createdAt: last.startsAt, id: String(last._id) })
        : null,
  };
}

export async function findEvent(id: string): Promise<EventRow> {
  const row = isValidObjectId(id) ? await GymEventModel.findById(id).lean() : null;
  if (!row) throw eventNotFound();
  return row as EventRow;
}

const times = (date: string, startTime: string, endTime: string) => ({
  startsAt: istInstant(date, startTime),
  endsAt: istInstant(date, endTime),
});

async function withTx<T>(fn: (s: ClientSession) => Promise<T>): Promise<T> {
  const session = await mongoose.startSession();
  try {
    let out: T;
    await session.withTransaction(async () => {
      out = await fn(session);
    });
    return out!;
  } finally {
    await session.endSession();
  }
}

async function attachPhoto(
  mediaId: string,
  staffId: string,
  eventId: Types.ObjectId,
  s: ClientSession,
) {
  const media = await claimMedia(mediaId, staffId, 'event', s);
  await Media.updateOne(
    { _id: media._id },
    { attachedTo: { type: 'event', id: eventId } },
    { session: s },
  );
  return embedMedia(media);
}

/** Replaced or removed photos are marked deleted; the media sweep removes the files. */
const dropPhoto = (mediaId: Types.ObjectId | undefined, s: ClientSession) =>
  mediaId ? Media.updateOne({ _id: mediaId }, { status: 'deleted' }, { session: s }) : null;

/** Creates once per (staff, clientId). Returns the row and whether it is new. */
export async function createEvent(
  staffId: string,
  input: CreateEvent & { description: string },
  now: Date,
) {
  const replay = await GymEventModel.findOne({
    createdBy: staffId,
    clientId: input.clientId,
  }).lean();
  if (replay) return { event: replay as EventRow, created: false };
  const rule = validateEventInput(input, now, { checkPast: true });
  if (rule) throw ruleError(rule);
  const _id = new mongoose.Types.ObjectId();
  try {
    await withTx(async (s) => {
      const photo = input.mediaId ? await attachPhoto(input.mediaId, staffId, _id, s) : null;
      await GymEventModel.create(
        [
          {
            _id,
            title: input.title,
            description: input.description,
            date: input.date,
            startTime: input.startTime,
            endTime: input.endTime,
            ...times(input.date, input.startTime, input.endTime),
            location: input.location,
            photo,
            createdBy: staffId,
            updatedBy: staffId,
            clientId: input.clientId,
          },
        ],
        { session: s },
      );
      await audit(
        { actorId: staffId, action: 'event.create', entity: 'event', entityId: _id },
        { session: s },
      );
    });
  } catch (e) {
    // Two taps with one clientId: the loser sees the winner's event.
    const winner = await GymEventModel.findOne({
      createdBy: staffId,
      clientId: input.clientId,
    }).lean();
    if (winner) return { event: winner as EventRow, created: false };
    throw e;
  }
  return { event: await findEvent(String(_id)), created: true };
}

export async function updateEvent(id: string, staffId: string, input: UpdateEvent, now: Date) {
  const before = await findEvent(id);
  const blocked = editBlocked(before, now);
  if (blocked) throw ruleError(blocked);
  const { mediaId, ...fields } = input;
  const next = { ...before, ...fields } as EventRow;
  const moved = fields.date !== undefined || fields.startTime !== undefined;
  const rule = validateEventInput(next, now, { checkPast: moved });
  if (rule) throw ruleError(rule);
  const changed = Object.keys(input).filter((k) =>
    k === 'mediaId'
      ? String(before.photo?.mediaId ?? null) !== String(mediaId)
      : before[k as keyof typeof fields] !== fields[k as keyof typeof fields],
  );
  await withTx(async (s) => {
    const set: Record<string, unknown> = {
      ...fields,
      ...times(next.date, next.startTime, next.endTime),
      updatedBy: staffId,
    };
    if (mediaId !== undefined && changed.includes('mediaId')) {
      await dropPhoto(before.photo?.mediaId as Types.ObjectId | undefined, s);
      set.photo = mediaId
        ? await attachPhoto(mediaId, staffId, before._id as Types.ObjectId, s)
        : null;
    }
    await GymEventModel.updateOne({ _id: before._id }, { $set: set }, { session: s });
    await audit(
      {
        actorId: staffId,
        action: 'event.update',
        entity: 'event',
        entityId: String(before._id),
        after: { changed },
      },
      { session: s },
    );
  });
  return findEvent(id);
}

export async function cancelEvent(
  id: string,
  staffId: string,
  reason: string | undefined,
  now: Date,
) {
  const before = await findEvent(id);
  const blocked = editBlocked(before, now);
  if (blocked) throw ruleError(blocked);
  await withTx(async (s) => {
    await GymEventModel.updateOne(
      { _id: before._id },
      {
        $set: {
          status: 'cancelled',
          cancelledAt: now,
          cancelledBy: staffId,
          cancelReason: reason || null,
          updatedBy: staffId,
        },
      },
      { session: s },
    );
    await audit(
      { actorId: staffId, action: 'event.cancel', entity: 'event', entityId: String(before._id) },
      { session: s },
    );
  });
  return findEvent(id);
}
