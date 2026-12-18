import type { ClientSession, Types } from 'mongoose';
import { enrollInquirySchema, type Role } from '../../contract';
import { statusFields } from '../../domain/inquiries/rules';
import { audit } from '../../lib/audit';
import { HttpError } from '../../lib/http-error';
import { Inquiry, type InquiryRow } from '../../models/inquiry';
import { User } from '../../models/user';
import { bumpLeadStat, statKeyOf } from '../leads/lead-stats';
import { createUserAccount, issueTemporaryPassword } from '../users/create-user';
import { findInquiry, findMatch, inquiryClosed, withTx } from './inquiries';

type Actor = { id: string; role: Role };

const alreadyEnrolled = (userId: Types.ObjectId | null | undefined) =>
  new HttpError(409, 'This inquiry is already enrolled', 'already_enrolled', {
    userId: userId ? String(userId) : null,
  });
const contactInUse = () =>
  new HttpError(409, 'This mobile or email is used by another account', 'contact_in_use');

/** Enrolled and lost inquiries cannot be enrolled or linked again. */
function assertOpen(row: InquiryRow) {
  if (row.status === 'enrolled') throw alreadyEnrolled(row.userId);
  if (!row.open) throw inquiryClosed();
}

/**
 * The close-out shared by enrol and link: enrolled, linked to the member, contact fields dropped
 * (the member record holds them now). Matches nothing when a concurrent change closed it first.
 */
async function closeAsEnrolled(
  row: InquiryRow,
  userId: Types.ObjectId | string,
  staffId: string,
  now: Date,
  action: 'inquiry.enroll' | 'inquiry.link',
  session: ClientSession,
) {
  const res = await Inquiry.updateOne(
    { _id: row._id, open: true },
    {
      $set: {
        ...statusFields('enrolled'),
        userId,
        closedAt: now,
        closedBy: staffId,
        updatedBy: staffId,
        followUpOn: null,
        phone: null,
        email: null,
        gender: null,
        dateOfBirth: null,
        purgeAt: null,
      },
    },
    { session },
  );
  if (res.matchedCount === 0) throw inquiryClosed();
  // In this transaction: a failed counter rolls the enrolment (and the new user) back too.
  await bumpLeadStat(statKeyOf(row), { enrolled: 1 }, session);
  await audit(
    {
      actorId: staffId,
      action,
      entity: 'inquiry',
      entityId: row._id,
      after: { userId: String(userId) },
    },
    { session },
  );
}

/**
 * Creates a member account from an inquiry through the shared user-creation service, and closes the
 * inquiry as enrolled, in one transaction. The temporary password exists only in the returned value.
 */
export async function enrollInquiry(actor: Actor, id: string, body: unknown, now: Date) {
  const row = await findInquiry(id);
  assertOpen(row);
  const input = enrollInquirySchema.parse(body);

  // Name the member (so staff can Link); reveal nothing about any other account.
  const taken = await User.find({ $or: [{ phone: input.phone }, { email: input.email }] })
    .select('role firstName')
    .lean();
  const member = taken.find((u) => u.role === 'member');
  if (member) {
    throw new HttpError(409, 'That person is already a member', 'member_exists', {
      member: { id: String(member._id), firstName: member.firstName },
    });
  }
  if (taken.length) throw contactInUse();

  const { temporaryPassword, passwordHash } = await issueTemporaryPassword();
  try {
    const user = await withTx(async (s) => {
      const created = await createUserAccount(actor, { ...input, role: 'member' }, passwordHash, s);
      await closeAsEnrolled(row, created._id, actor.id, now, 'inquiry.enroll', s);
      return created;
    });
    return { row: await findInquiry(id), user, temporaryPassword };
  } catch (e) {
    // A race with the pre-check: the same mobile or email was taken in between.
    if (e instanceof HttpError && e.code === 'conflict') throw contactInUse();
    throw e;
  }
}

/** Closes the inquiry as enrolled against the existing member that matches it. No user is created. */
export async function linkInquiry(actor: Actor, id: string, userId: string, now: Date) {
  const row = await findInquiry(id);
  assertOpen(row);
  const match = await findMatch(row);
  if (!match || match.id !== userId) {
    throw new HttpError(409, 'Only the matching member can be linked', 'link_not_allowed');
  }
  await withTx((s) => closeAsEnrolled(row, match.id, actor.id, now, 'inquiry.link', s));
  return findInquiry(id);
}
