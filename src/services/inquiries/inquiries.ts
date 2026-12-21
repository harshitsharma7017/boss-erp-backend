import mongoose, { type ClientSession, type Types } from 'mongoose';
import {
  INQUIRY_FOLLOW_UPS_MAX,
  INQUIRY_PAGE_SIZE,
  type AddFollowUp,
  type InquiryView,
  type LoseInquiry,
  type UpdateInquiry,
  type createInquirySchema,
} from '../../contract';
import { decodeCursor, encodeCursor } from '../../domain/feed/cursor';
import {
  InquiryClosedError,
  followUpDateAllowed,
  purgeAtFor,
  searchFilter,
  statusAfterFollowUp,
  statusFields,
} from '../../domain/inquiries/rules';
import { todayIst } from '../../domain/roster-rules';
import { campaignKeyOf } from '../../domain/leads/campaign';
import { audit } from '../../lib/audit';
import { HttpError } from '../../lib/http-error';
import { CallLog } from '../../models/call-log';
import { Inquiry, type InquiryRow } from '../../models/inquiry';
import { User } from '../../models/user';
import { bumpLeadStat, moveLeadStat, statKeyOf } from '../leads/lead-stats';
import { suppress, suppressionDigests } from '../leads/suppression';
import type { MemberRef } from './dto';

type CreateInput = ReturnType<typeof createInquirySchema.parse>;

export const inquiryNotFound = () => new HttpError(404, 'Inquiry not found', 'inquiry_not_found');
export const inquiryClosed = () => new HttpError(409, 'This inquiry is closed', 'inquiry_closed');
const dateInvalid = () =>
  new HttpError(400, 'Pick a follow-up date from today to a year ahead', 'follow_up_date_invalid');
const campaignNotAllowed = () =>
  new HttpError(400, 'A campaign is for Meta ads inquiries only', 'campaign_not_allowed');
const inquiryExists = (inquiryId: unknown) =>
  new HttpError(409, 'An open inquiry already has this mobile number', 'inquiry_exists', {
    inquiryId: String(inquiryId),
  });

/** YYYY-MM-DD to the stored Date (UTC midnight of the IST day). */
export const dayDate = (d: string) => new Date(`${d}T00:00:00Z`);

export async function withTx<T>(fn: (s: ClientSession) => Promise<T>): Promise<T> {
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

const isDuplicate = (e: unknown) => (e as { code?: number }).code === 11000;

export async function findInquiry(id: string): Promise<InquiryRow> {
  const row = /^[0-9a-f]{24}$/i.test(id) ? await Inquiry.findById(id).lean() : null;
  if (!row) throw inquiryNotFound();
  return row as InquiryRow;
}

/** The open inquiry that holds this mobile, other than `exceptId`. */
async function openWithPhone(phone: string, exceptId?: Types.ObjectId) {
  return Inquiry.findOne(
    { phone, open: true, ...(exceptId ? { _id: { $ne: exceptId } } : {}) },
    { _id: 1 },
  ).lean();
}

/** An existing member with this inquiry's mobile or email (open inquiries only). Never a staff account. */
export async function findMatch(row: InquiryRow): Promise<MemberRef | null> {
  if (!row.open) return null;
  const or = [
    row.phone ? { phone: row.phone } : null,
    row.email ? { email: row.email } : null,
  ].filter((c) => c !== null);
  if (!or.length) return null;
  const users = await User.find({ $or: or }).select('role firstName').lean();
  const member = users.find((u) => u.role === 'member');
  return member ? { id: String(member._id), firstName: member.firstName } : null;
}

interface Sort {
  filter: Record<string, unknown>;
  field: 'followUpOn' | 'createdAt' | 'closedAt';
  dir: 1 | -1;
}

function sortFor(view: InquiryView, today: string): Sort {
  switch (view) {
    case 'due':
      return {
        filter: { open: true, followUpOn: { $lte: dayDate(today) } },
        field: 'followUpOn',
        dir: 1,
      };
    case 'open':
      return { filter: { open: true }, field: 'createdAt', dir: -1 };
    default:
      return { filter: { status: view }, field: 'closedAt', dir: -1 };
  }
}

/** One page of a view (Due, Open, Enrolled or Lost) with an opaque cursor. */
export async function pageInquiries(
  view: InquiryView,
  q: string | undefined,
  cursor: string | undefined,
  now: Date,
): Promise<{ rows: InquiryRow[]; nextCursor: string | null }> {
  const { filter, field, dir } = sortFor(view, todayIst(now));
  const where: Record<string, unknown>[] = [filter];
  if (q) where.push(searchFilter(q));
  if (cursor !== undefined) {
    const c = decodeCursor(cursor);
    if (!c) throw new HttpError(400, 'Invalid cursor', 'invalid_cursor');
    const op = dir === 1 ? '$gt' : '$lt';
    where.push({
      $or: [{ [field]: { [op]: c.createdAt } }, { [field]: c.createdAt, _id: { [op]: c.id } }],
    });
  }
  const found = (await Inquiry.find({ $and: where })
    .sort({ [field]: dir, _id: dir })
    .limit(INQUIRY_PAGE_SIZE + 1)
    .lean()) as InquiryRow[];
  const rows = found.slice(0, INQUIRY_PAGE_SIZE);
  const last = rows[rows.length - 1];
  const key = last?.[field];
  return {
    rows,
    nextCursor:
      found.length > INQUIRY_PAGE_SIZE && last && key
        ? encodeCursor({ createdAt: key, id: String(last._id) })
        : null,
  };
}

export const dueCount = (now: Date) =>
  Inquiry.countDocuments({ open: true, followUpOn: { $lte: dayDate(todayIst(now)) } });

/**
 * Creates once per (staff, clientId). A second open inquiry for one mobile gives 409 inquiry_exists.
 * The lead suppression list is deliberately NOT checked here: it only stops the Meta CSV import from
 * bringing back someone who was erased or purged. A person who comes back on their own (walks in,
 * calls) is a new contact, and staff may record them.
 */
export async function createInquiry(staffId: string, input: CreateInput, now: Date) {
  const mine = { createdBy: staffId, clientId: input.clientId };
  const replay = await Inquiry.findOne(mine).lean();
  if (replay) return { row: replay as InquiryRow, created: false };
  if (!followUpDateAllowed(input.followUpOn, todayIst(now))) throw dateInvalid();
  const dup = await openWithPhone(input.phone);
  if (dup) throw inquiryExists(dup._id);

  const _id = new mongoose.Types.ObjectId();
  const campaign = input.source === 'meta_ads' ? (input.campaign ?? null) : null;
  try {
    await withTx(async (s) => {
      await Inquiry.create(
        [
          {
            _id,
            name: input.name,
            phone: input.phone,
            email: input.email ?? null,
            gender: input.gender ?? null,
            dateOfBirth: input.dateOfBirth ? dayDate(input.dateOfBirth) : null,
            source: input.source,
            campaign,
            campaignKey: campaign ? campaignKeyOf(campaign) : null,
            goal: input.goal ?? null,
            preferredTime: input.preferredTime ?? null,
            notes: input.notes,
            ...statusFields('new'),
            followUpOn: dayDate(input.followUpOn),
            createdBy: staffId,
            updatedBy: staffId,
            clientId: input.clientId,
            // The injected clock, not the database's: lead stats count it by IST month.
            createdAt: now,
          },
        ],
        { session: s },
      );
      await bumpLeadStat(
        statKeyOf({ createdAt: now, source: input.source, campaign }),
        { created: 1 },
        s,
      );
      await audit(
        {
          actorId: staffId,
          action: 'inquiry.create',
          entity: 'inquiry',
          entityId: _id,
          after: { source: input.source },
        },
        { session: s },
      );
    });
  } catch (e) {
    // Two taps with one clientId: the loser sees the winner's inquiry.
    const winner = await Inquiry.findOne(mine).lean();
    if (winner) return { row: winner as InquiryRow, created: false };
    if (isDuplicate(e)) {
      const other = await openWithPhone(input.phone);
      if (other) throw inquiryExists(other._id);
    }
    throw e;
  }
  return { row: await findInquiry(String(_id)), created: true };
}

const sameValue = (a: unknown, b: unknown) =>
  a instanceof Date && b instanceof Date
    ? a.getTime() === b.getTime()
    : (a ?? null) === (b ?? null);

export async function updateInquiry(id: string, staffId: string, input: UpdateInquiry, now: Date) {
  const before = await findInquiry(id);
  if (!before.open) throw inquiryClosed();
  if (input.followUpOn !== undefined && !followUpDateAllowed(input.followUpOn, todayIst(now))) {
    throw dateInvalid();
  }
  // Campaign rules: only Meta ads inquiries carry one; leaving Meta ads clears it.
  const source = input.source ?? before.source;
  let campaign = input.campaign !== undefined ? input.campaign : (before.campaign ?? null);
  if (source !== 'meta_ads') {
    if (input.campaign) throw campaignNotAllowed();
    campaign = null;
  }
  const { campaign: _c, ...rest } = input;
  const set: Record<string, unknown> = {};
  const changed: string[] = [];
  const effective: Record<string, unknown> = {
    ...rest,
    campaign,
    campaignKey: campaign ? campaignKeyOf(campaign) : null,
  };
  for (const [key, raw] of Object.entries(effective)) {
    if (raw === undefined) continue;
    const value =
      (key === 'dateOfBirth' || key === 'followUpOn') && raw !== null
        ? dayDate(raw as string)
        : raw;
    if (!sameValue(value, before[key as keyof InquiryRow])) {
      set[key] = value;
      changed.push(key);
    }
  }
  if (!changed.length) return before;
  // campaignKey follows campaign; it is not a field of its own to report.
  const reported = changed.filter((c) => c !== 'campaignKey');
  try {
    await withTx(async (s) => {
      const res = await Inquiry.updateOne(
        { _id: before._id, open: true },
        { $set: { ...set, updatedBy: staffId } },
        { session: s },
      );
      if (res.matchedCount === 0) throw inquiryClosed();
      if ('source' in set || 'campaignKey' in set) {
        await moveLeadStat(
          statKeyOf(before),
          statKeyOf({ createdAt: before.createdAt, source, campaign }),
          s,
        );
      }
      await audit(
        {
          actorId: staffId,
          action: 'inquiry.update',
          entity: 'inquiry',
          entityId: before._id,
          after: { changed: reported },
        },
        { session: s },
      );
    });
  } catch (e) {
    if (isDuplicate(e) && typeof set.phone === 'string') {
      const other = await openWithPhone(set.phone, before._id);
      if (other) throw inquiryExists(other._id);
    }
    throw e;
  }
  return findInquiry(id);
}

export async function addFollowUp(id: string, staffId: string, input: AddFollowUp, now: Date) {
  const before = await findInquiry(id);
  try {
    statusAfterFollowUp(before.status);
  } catch (e) {
    if (e instanceof InquiryClosedError) throw inquiryClosed();
    throw e;
  }
  if (!followUpDateAllowed(input.nextFollowUpOn, todayIst(now))) throw dateInvalid();
  const next = dayDate(input.nextFollowUpOn);
  const res = await Inquiry.updateOne(
    // The log holds at most INQUIRY_FOLLOW_UPS_MAX entries: no 101st element may exist.
    {
      _id: before._id,
      open: true,
      [`followUps.${INQUIRY_FOLLOW_UPS_MAX - 1}`]: { $exists: false },
    },
    {
      $push: { followUps: { at: now, by: staffId, note: input.note, nextFollowUpOn: next } },
      $set: {
        ...statusFields(statusAfterFollowUp(before.status)),
        followUpOn: next,
        updatedBy: staffId,
      },
    },
  );
  if (res.matchedCount === 0) {
    const now2 = await findInquiry(id);
    if (!now2.open) throw inquiryClosed();
    throw new HttpError(409, 'This inquiry has the most follow-ups allowed', 'follow_up_limit');
  }
  return findInquiry(id);
}

/**
 * Marks an open inquiry lost (deleted by TTL 180 days later). A Meta lead's lead id is put on the
 * suppression list in the same transaction, so an old export never re-creates it after the purge. Its
 * mobile is not, so the person may still walk in or enquire again in a new Meta lead.
 */
export async function loseInquiry(
  id: string,
  staffId: string,
  input: LoseInquiry,
  now: Date,
  suppressionKey: Buffer,
) {
  const before = await findInquiry(id);
  if (!before.open) throw inquiryClosed();
  await withTx(async (s) => {
    const res = await Inquiry.updateOne(
      { _id: before._id, open: true },
      {
        $set: {
          ...statusFields('lost'),
          followUpOn: null,
          lostReason: input.reason,
          lostNote: input.note || null,
          closedAt: now,
          closedBy: staffId,
          updatedBy: staffId,
          purgeAt: purgeAtFor('lost', now),
        },
      },
      { session: s },
    );
    if (res.matchedCount === 0) throw inquiryClosed();
    await suppress(
      suppressionDigests(suppressionKey, { externalLeadId: before.externalLeadId }),
      now,
      s,
    );
    await audit(
      {
        actorId: staffId,
        action: 'inquiry.lose',
        entity: 'inquiry',
        entityId: before._id,
        after: { reason: input.reason },
      },
      { session: s },
    );
  });
  return findInquiry(id);
}

/**
 * Hard delete, any status, any source (owner only; erasure requests). The mobile and Meta lead id go on
 * the suppression list in the same transaction, so re-uploading a Meta export never brings them back.
 */
export async function deleteInquiry(
  id: string,
  staffId: string,
  now: Date,
  suppressionKey: Buffer,
) {
  const before = await findInquiry(id);
  await withTx(async (s) => {
    const res = await Inquiry.deleteOne({ _id: before._id }, { session: s });
    if (res.deletedCount === 0) throw inquiryNotFound();
    await suppress(suppressionDigests(suppressionKey, before), now, s);
    // Erasure reaches the AI call log too: the name, the summary and the link go with the inquiry.
    await CallLog.updateMany(
      { inquiryId: before._id },
      { $set: { lead: null, inquiryId: null, summary: null } },
      { session: s },
    );
    await audit(
      {
        actorId: staffId,
        action: 'inquiry.delete',
        entity: 'inquiry',
        entityId: before._id,
        after: { status: before.status },
      },
      { session: s },
    );
  });
}
