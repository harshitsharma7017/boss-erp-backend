import type { Types } from 'mongoose';
import type { z } from 'zod';
import {
  MEMBER_PAGE_SIZE,
  type createMemberWithMembershipSchema,
  type MemberRow,
  type MembersQuery,
  type Role,
} from '../../contract';
import { balancePaise } from '../../domain/finance/dues';
import { defaultRenewalStart, renewalState } from '../../domain/finance/membership';
import { todayIst } from '../../domain/roster-rules';
import { canManage } from '../../domain/users/manage';
import { escapeRegex } from '../../domain/text/escape-regex';
import { HttpError } from '../../lib/http-error';
import { withTx } from '../../lib/tx';
import { Membership, type MembershipRow } from '../../models/membership';
import { Payment, type PaymentRow } from '../../models/payment';
import { TrainerAssignment } from '../../models/trainer-assignment';
import { User } from '../../models/user';
import { createUserAccount, issueTemporaryPassword } from '../users/create-user';
import { userListItem } from '../users/dto';
import { loadNames, membershipSummaries, paymentRows } from './dto';
import { notFound, toOid } from './errors';
import { createMembershipIn, type Warning } from './memberships';
import { ensureReceiptCounter, recordPaymentIn } from './payments';

type Actor = { id: string; role: Role };

const contactInUse = () =>
  new HttpError(409, 'This mobile or email is used by another account', 'contact_in_use');

interface Cursor {
  n: string;
  i: string;
}
const encode = (c: Cursor) => Buffer.from(JSON.stringify(c)).toString('base64url');
function decode(s: string): Cursor {
  try {
    const v = JSON.parse(Buffer.from(s, 'base64url').toString('utf8')) as Partial<Cursor>;
    if (typeof v.n === 'string' && typeof v.i === 'string' && /^[0-9a-f]{24}$/.test(v.i)) {
      return { n: v.n, i: v.i };
    }
  } catch {
    // fall through
  }
  throw new HttpError(400, 'Invalid cursor', 'invalid_cursor');
}

/** The membership to show for a member: the active one, else the next upcoming, else the latest. */
function pickCurrent(live: MembershipRow[], today: string): MembershipRow | null {
  if (!live.length) return null;
  const active = live.filter((m) => m.startDate <= today && today <= m.endDate);
  if (active.length) return active.sort((a, b) => b.endDate.localeCompare(a.endDate))[0]!;
  const upcoming = live.filter((m) => m.startDate > today);
  if (upcoming.length) return upcoming.sort((a, b) => a.startDate.localeCompare(b.startDate))[0]!;
  return latestOf(live);
}

export function latestOf(live: MembershipRow[]): MembershipRow {
  return [...live].sort(
    (a, b) =>
      b.endDate.localeCompare(a.endDate) ||
      b.startDate.localeCompare(a.startDate) ||
      String(b._id).localeCompare(String(a._id)),
  )[0]!;
}

interface MemberFacts {
  id: string;
  firstName: string;
  current: MembershipRow | null;
  balance: number;
  renewal: ReturnType<typeof renewalState>;
  suggestedStart: string;
}

function factsFor(
  user: { _id: Types.ObjectId; firstName: string },
  live: MembershipRow[],
  today: string,
): MemberFacts {
  const latest = live.length ? latestOf(live) : null;
  const renewed = latest
    ? live.some((m) => String(m.previousMembershipId) === String(latest._id))
    : false;
  return {
    id: String(user._id),
    firstName: user.firstName,
    current: pickCurrent(live, today),
    balance: live.reduce((sum, m) => sum + balancePaise(m, m.paidPaise), 0),
    renewal: latest ? renewalState(latest, renewed, today) : null,
    suggestedStart: latest ? defaultRenewalStart(latest.endDate, today) : today,
  };
}

const matchesView = (f: MemberFacts, view: MembersQuery['view'], today: string): boolean => {
  switch (view) {
    case 'all':
      return true;
    case 'active': {
      const c = f.current;
      return !!c && c.startDate <= today && today <= c.endDate;
    }
    case 'none':
      return f.current === null;
    case 'dues':
      return f.balance > 0;
    default:
      return f.renewal === view;
  }
};

/**
 * One page of the members console. Membership state is derived, so the filter runs over every
 * member's live memberships in memory (fine to low thousands of members), then pages by name.
 */
export async function consoleList(query: MembersQuery, now: Date) {
  const today = todayIst(now);
  const filter: Record<string, unknown> = { role: 'member' };
  if (query.q) {
    const rx = new RegExp(escapeRegex(query.q), 'i');
    filter.$or = [{ firstName: rx }, { email: rx }, { phone: rx }];
  }
  const users = await User.find(filter, { firstName: 1 }).lean();
  const live = (await Membership.find({
    memberId: { $in: users.map((u) => u._id) },
    voidedAt: null,
  }).lean()) as MembershipRow[];
  const byMember = new Map<string, MembershipRow[]>();
  for (const m of live) {
    const key = String(m.memberId);
    byMember.set(key, [...(byMember.get(key) ?? []), m]);
  }
  let facts = users
    .map((u) => factsFor(u, byMember.get(String(u._id)) ?? [], today))
    .filter((f) => matchesView(f, query.view, today));
  if (query.trainerId) {
    facts = facts.filter(
      (f) => f.current?.trainerId && String(f.current.trainerId) === query.trainerId,
    );
  }
  const key = (f: MemberFacts): Cursor => ({ n: f.firstName.toLowerCase(), i: f.id });
  facts.sort((a, b) => {
    const [x, y] = [key(a), key(b)];
    return x.n.localeCompare(y.n) || x.i.localeCompare(y.i);
  });
  if (query.cursor !== undefined) {
    const c = decode(query.cursor);
    facts = facts.filter((f) => {
      const k = key(f);
      return k.n.localeCompare(c.n) > 0 || (k.n === c.n && k.i > c.i);
    });
  }
  const page = facts.slice(0, MEMBER_PAGE_SIZE);
  const last = page[page.length - 1];
  const summaries = await membershipSummaries(
    page.flatMap((f) => (f.current ? [f.current] : [])),
    today,
  );
  const byId = new Map(summaries.map((s) => [s.id, s]));
  const rows: MemberRow[] = page.map((f) => ({
    member: { id: f.id, firstName: f.firstName },
    current: f.current ? (byId.get(String(f.current._id)) ?? null) : null,
    balancePaise: f.balance,
    suggestedStart: f.suggestedStart,
  }));
  return {
    rows,
    nextCursor: facts.length > MEMBER_PAGE_SIZE && last ? encode(key(last)) : null,
  };
}

/** Staff only: the one finance response with a phone number (for members the actor manages). */
export async function memberDetail(actor: Actor, id: string, now: Date) {
  const today = todayIst(now);
  const oid = toOid(id);
  const user = oid
    ? await User.findOne({ _id: oid, role: 'member' }).select('+phone').lean()
    : null;
  if (!user) throw notFound.member();
  const [rows, payments, assignments] = await Promise.all([
    Membership.find({ memberId: user._id }).sort({ startDate: -1, _id: -1 }).lean() as Promise<
      MembershipRow[]
    >,
    Payment.find({ memberId: user._id })
      .sort({ receivedOn: -1, _id: -1 })
      .limit(200)
      .lean() as Promise<PaymentRow[]>,
    TrainerAssignment.find({ memberId: user._id }).sort({ from: -1, _id: -1 }).lean(),
  ]);
  const live = rows.filter((m) => !m.voidedAt);
  const ends = new Map(rows.map((m) => [String(m._id), m.endDate]));
  const names = await loadNames(assignments.map((a) => a.trainerId));
  return {
    member: {
      id: String(user._id),
      firstName: user.firstName,
      email: user.email,
      phone: canManage(actor.role, 'member') ? (user.phone ?? null) : null,
      status: user.status,
    },
    memberships: await membershipSummaries(rows, today),
    payments: await paymentRows(payments),
    assignments: assignments.map((a) => {
      const end = ends.get(String(a.membershipId));
      return {
        trainer: {
          id: String(a.trainerId),
          firstName: names.get(String(a.trainerId))?.firstName ?? 'Former staff',
          role: 'trainer' as const,
        },
        membershipId: String(a.membershipId),
        from: a.from,
        to: a.to ?? (end && end < today ? end : null),
        reason: a.reason,
      };
    }),
    suggestedStart: live.length ? defaultRenewalStart(latestOf(live).endDate, today) : today,
  };
}

/**
 * Adds a member with an optional first membership and payment in one transaction: any failure
 * leaves no user. The password is hashed first; the temporary password exists only in the result.
 */
export async function createMemberWithMembership(
  actor: Actor,
  input: z.output<typeof createMemberWithMembershipSchema>,
  now: Date,
) {
  const { user: userInput, membership: membershipInput, payment: paymentInput } = input;
  const taken = await User.findOne(
    { $or: [{ phone: userInput.phone }, { email: String(userInput.email).toLowerCase() }] },
    { _id: 1 },
  ).lean();
  if (taken) throw contactInUse();
  const { temporaryPassword, passwordHash } = await issueTemporaryPassword();
  if (paymentInput) await ensureReceiptCounter(now);
  try {
    const out = await withTx(async (s) => {
      const user = await createUserAccount(
        actor,
        { ...userInput, role: 'member' },
        passwordHash,
        s,
      );
      let membership: MembershipRow | null = null;
      let payment: PaymentRow | null = null;
      let warnings: Warning[] = [];
      if (membershipInput) {
        const made = await createMembershipIn(
          actor,
          { ...membershipInput, memberId: user.id },
          now,
          s,
        );
        membership = made.row;
        warnings = made.warnings;
        if (paymentInput) {
          const paid = await recordPaymentIn(actor, membership._id, paymentInput, now, s);
          membership = paid.membership;
          payment = paid.payment;
        }
      }
      return { user, membership, payment, warnings };
    });
    return { ...out, temporaryPassword };
  } catch (e) {
    // A race with the pre-check: the mobile or email was taken in between.
    if (e instanceof HttpError && e.code === 'conflict') throw contactInUse();
    throw e;
  }
}

export { userListItem };
