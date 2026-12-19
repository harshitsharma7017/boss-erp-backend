import { Types } from 'mongoose';
import {
  CALLS_PAGE_SIZE,
  callRowSchema,
  type CallRow,
  type CallSettings,
  type CallStatus,
  type UpdateCallSettings,
} from '../../contract';
import type { Env } from '../../config/env';
import { decodeCursor, encodeCursor } from '../../domain/feed/cursor';
import { containsContactInfo } from '../../domain/safety/contact-filter';
import { audit } from '../../lib/audit';
import { HttpError } from '../../lib/http-error';
import { withTx } from '../../lib/tx';
import { CallLog } from '../../models/call-log';
import { CallSettingsModel } from '../../models/call-settings';
import { CallTranscript } from '../../models/call-transcript';
import { User } from '../../models/user';
import { loadCallSettings } from './settings';

/** '+91 ••••• •1031': the last four digits only, built here so no client ever holds more. */
export const maskCaller = (tail: string): string => `+91 ••••• •${tail.padStart(4, '•')}`;

export async function callStatus(env: Pick<Env, 'calls'>): Promise<CallStatus> {
  const { enabled } = await loadCallSettings();
  return {
    provider: env.calls.provider,
    configured: env.calls.configured,
    enabled,
    live: env.calls.configured && enabled,
  };
}

/** Newest first, 20 a page. `leads` = outcome lead; `not_leads` = every other outcome. */
export async function pageCalls(view: 'all' | 'leads' | 'not_leads', cursor?: string) {
  const filter: Record<string, unknown> = {};
  if (view === 'leads') filter.outcome = 'lead';
  if (view === 'not_leads') filter.outcome = { $ne: 'lead' };
  if (cursor) {
    const c = decodeCursor(cursor);
    if (!c) throw HttpError.badRequest('Invalid cursor');
    filter.$or = [
      { receivedAt: { $lt: c.createdAt } },
      { receivedAt: c.createdAt, _id: { $lt: new Types.ObjectId(c.id) } },
    ];
  }
  const rows = await CallLog.find(filter)
    .sort({ receivedAt: -1, _id: -1 })
    .limit(CALLS_PAGE_SIZE + 1)
    .lean();
  const page = rows.slice(0, CALLS_PAGE_SIZE);
  const memberIds = page.flatMap((r) => (r.memberId ? [r.memberId] : []));
  const members = memberIds.length
    ? await User.find({ _id: { $in: memberIds } }, { firstName: 1 }).lean()
    : [];
  const firstName = new Map(members.map((m) => [String(m._id), m.firstName]));
  const last = page[page.length - 1];
  return {
    calls: page.map((r): CallRow =>
      callRowSchema.parse({
        id: String(r._id),
        at: r.startedAt.toISOString(),
        durationSec: r.durationSec ?? null,
        callerMasked: maskCaller(r.callerTail),
        language: r.language ?? null,
        outcome: r.outcome,
        lead: r.lead
          ? {
              name: r.lead.name,
              goal: r.lead.goal ?? null,
              preferredTime: r.lead.preferredTime ?? null,
            }
          : null,
        leadStatus: r.leadStatus,
        inquiryId: r.inquiryId ? String(r.inquiryId) : null,
        existingMember:
          r.memberId && firstName.has(String(r.memberId))
            ? { firstName: firstName.get(String(r.memberId)) }
            : null,
        summary: r.summary ?? null,
        hasTranscript: r.hasTranscript,
      }),
    ),
    nextCursor:
      rows.length > CALLS_PAGE_SIZE && last
        ? encodeCursor({ createdAt: last.receivedAt, id: String(last._id) })
        : null,
  };
}

const transcriptNotFound = () =>
  new HttpError(404, 'The transcript is not available', 'transcript_not_found');

/** The transcript of a call; 404 once it has been purged (30 days) or when the call had none. */
export async function transcriptOf(id: string) {
  if (!Types.ObjectId.isValid(id)) throw transcriptNotFound();
  const row = await CallTranscript.findOne({ callLogId: id }, { lines: 1 }).lean();
  if (!row) throw transcriptNotFound();
  return { lines: row.lines.map((l) => ({ from: l.from, text: l.text })) };
}

/**
 * Owner edit. The greeting is read aloud to callers, so it may not carry a phone number, email or
 * link. Audited only when something changes, with the key names only (never the greeting text).
 */
export async function updateCallSettings(
  actorId: string,
  patch: UpdateCallSettings,
): Promise<CallSettings> {
  if (patch.greeting !== undefined && containsContactInfo(patch.greeting)) {
    throw new HttpError(
      400,
      'The greeting cannot contain a phone number, email or link',
      'greeting_contact_info',
    );
  }
  return withTx(async (session) => {
    const before = await loadCallSettings();
    const after: CallSettings = { ...before };
    const changed: string[] = [];
    for (const key of Object.keys(patch) as (keyof CallSettings)[]) {
      const value = patch[key];
      if (value !== undefined && JSON.stringify(value) !== JSON.stringify(before[key])) {
        (after as Record<string, unknown>)[key] = value;
        changed.push(key);
      }
    }
    if (after.hoursTo <= after.hoursFrom) {
      throw new HttpError(400, 'Closing time must be after opening time', 'invalid_hours');
    }
    if (changed.length === 0) return before;
    const row = await CallSettingsModel.findOneAndUpdate(
      { key: 'default' },
      { $set: { ...after, updatedBy: actorId } },
      { upsert: true, returnDocument: 'after', session },
    );
    await audit(
      {
        actorId,
        action: 'call_settings.update',
        entity: 'call_settings',
        entityId: row!._id,
        after: { changed },
      },
      { session },
    );
    return after;
  });
}
