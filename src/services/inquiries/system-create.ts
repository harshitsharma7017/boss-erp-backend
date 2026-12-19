import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { INQUIRY_FOLLOW_UPS_MAX, type InquiryGoal, type InquiryTime } from '../../contract';
import { statusFields } from '../../domain/inquiries/rules';
import { SYSTEM_ACTORS } from '../../domain/inquiries/system-actors';
import { todayIst } from '../../domain/roster-rules/week';
import { audit } from '../../lib/audit';
import { suppressionDigest } from '../../lib/lead-suppression';
import { withTx } from '../../lib/tx';
import { Inquiry } from '../../models/inquiry';
import { User } from '../../models/user';
import { bumpLeadStat, statKeyOf } from '../leads/lead-stats';
import { suppressedOf } from '../leads/suppression';

export type SystemLeadResult = 'created' | 'open_inquiry' | 'member' | 'suppressed';
export type SystemOrigin = 'website' | 'ai_call';

export interface SystemLeadInput {
  name: string;
  /** Normalised Indian mobile, `+91XXXXXXXXXX`. */
  phone: string;
  goal?: InquiryGoal;
  preferredTime?: InquiryTime;
  notes?: string;
  consent?: { version: string; at: Date };
}

/** Fixed text for the follow-up added to an open inquiry: it holds nothing the person typed. */
const AGAIN_NOTE: Record<SystemOrigin, string> = {
  website: 'Enquired again on the website',
  ai_call: 'Called again (AI receptionist)',
};

const dayDate = (d: string) => new Date(`${d}T00:00:00Z`);
const isDuplicate = (e: unknown) => (e as { code?: number }).code === 11000;

/**
 * A lead from the website form or the AI receptionist, created as the fixed system actor. Checks, in
 * this order:
 *  1. the mobile is on the suppression list (an erased person is never re-created, even by someone
 *     else typing their number): nothing is written;
 *  2. a member has the mobile: nothing is written (the import rule);
 *  3. an open inquiry has it: a follow-up with fixed text is added and its follow-up date moves up to
 *     today when it was later (an overdue one stays overdue); the status is not changed, because
 *     nobody has contacted the person;
 *  4. otherwise the inquiry (due today) and its lead counter are created in one transaction, with an
 *     `inquiry.create` audit row holding the source and origin only.
 * Any failure is re-thrown as a plain `Error('system inquiry failed')` with no cause, because a
 * duplicate-key message names the phone and a 500 would log it.
 */
export async function createSystemInquiry(
  origin: SystemOrigin,
  input: SystemLeadInput,
  now: Date,
  suppressionKey: Buffer,
): Promise<{ result: SystemLeadResult; inquiryId: string | null }> {
  try {
    if ((await suppressedOf([suppressionDigest(suppressionKey, 'phone', input.phone)])).size > 0) {
      return { result: 'suppressed', inquiryId: null };
    }
    if (await User.exists({ role: 'member', phone: input.phone })) {
      return { result: 'member', inquiryId: null };
    }
    const open = await noteOpenInquiry(origin, input.phone, now);
    if (open) return { result: 'open_inquiry', inquiryId: open };

    try {
      const id = new mongoose.Types.ObjectId();
      const actor = SYSTEM_ACTORS[origin];
      await withTx(async (s) => {
        await Inquiry.create(
          [
            {
              _id: id,
              name: input.name,
              phone: input.phone,
              source: origin,
              origin,
              goal: input.goal ?? null,
              preferredTime: input.preferredTime ?? null,
              notes: input.notes ?? '',
              consent: input.consent ?? null,
              ...statusFields('new'),
              followUpOn: dayDate(todayIst(now)),
              createdBy: actor,
              updatedBy: actor,
              clientId: `${origin}-${randomUUID()}`,
              createdAt: now,
            },
          ],
          { session: s },
        );
        await bumpLeadStat(statKeyOf({ createdAt: now, source: origin }), { created: 1 }, s);
        await audit(
          {
            actorId: actor,
            action: 'inquiry.create',
            entity: 'inquiry',
            entityId: id,
            after: { source: origin, origin },
          },
          { session: s },
        );
      });
      return { result: 'created', inquiryId: String(id) };
    } catch (e) {
      if (!isDuplicate(e)) throw e;
      // Another request created an open inquiry for this mobile a moment ago.
      const raced = await noteOpenInquiry(origin, input.phone, now);
      if (raced) return { result: 'open_inquiry', inquiryId: raced };
      throw e;
    }
  } catch {
    // No cause is attached: a duplicate-key message holds the phone.
    throw new Error('system inquiry failed');
  }
}

/** Adds the system follow-up to the open inquiry with this mobile; returns its id, or null when none. */
async function noteOpenInquiry(
  origin: SystemOrigin,
  phone: string,
  now: Date,
): Promise<string | null> {
  const open = await Inquiry.findOne({ open: true, phone }, { followUpOn: 1 }).lean();
  if (!open) return null;
  const today = dayDate(todayIst(now));
  const next = open.followUpOn && open.followUpOn < today ? open.followUpOn : today;
  // At most 100 follow-ups: when the log is full the note is dropped and the date still moves up.
  const pushed = await Inquiry.updateOne(
    { _id: open._id, open: true, [`followUps.${INQUIRY_FOLLOW_UPS_MAX - 1}`]: { $exists: false } },
    {
      $push: {
        followUps: {
          at: now,
          by: SYSTEM_ACTORS[origin],
          note: AGAIN_NOTE[origin],
          nextFollowUpOn: next,
        },
      },
      $set: { followUpOn: next },
    },
  );
  if (pushed.matchedCount === 0) {
    await Inquiry.updateOne({ _id: open._id, open: true }, { $set: { followUpOn: next } });
  }
  return String(open._id);
}
