import type {
  ContactChannel,
  RenewalCount,
  RenewalRow,
  RenewalsList,
  RenewalState,
  Role,
} from '../../contract';
import { RENEWAL_DUE_DAYS, OVERDUE_WINDOW_DAYS, RENEWAL_LIST_MAX } from '../../contract';
import { renewalState } from '../../domain/finance/membership';
import { todayIst } from '../../domain/roster-rules';
import { addDays } from '../../domain/roster-rules/week';
import { canManage } from '../../domain/users/manage';
import { audit } from '../../lib/audit';
import { Membership, type MembershipRow } from '../../models/membership';
import { RenewalContact } from '../../models/renewal-contact';
import { RenewalReminder } from '../../models/renewal-reminder';
import { User } from '../../models/user';
import { loadNames, membershipSummaries } from './dto';
import { notFound, toOid } from './errors';
import { latestOf } from './members';

type Actor = { id: string; role: Role };

/**
 * Each member's latest live membership that has not been renewed (no live membership names it as
 * its predecessor) and ends within [from, to]. This is the one definition of "needs a renewal" for
 * the lists, the nav count and the reminder sweep; it matches the members console.
 */
export async function unrenewedLatest(range: {
  from?: string;
  to?: string;
}): Promise<MembershipRow[]> {
  const end: Record<string, string> = {};
  if (range.from) end.$gte = range.from;
  if (range.to) end.$lte = range.to;
  const candidates = (await Membership.find({
    voidedAt: null,
    ...(range.from || range.to ? { endDate: end } : {}),
  }).lean()) as MembershipRow[];
  if (!candidates.length) return [];
  const live = (await Membership.find({
    memberId: { $in: [...new Set(candidates.map((c) => String(c.memberId)))] },
    voidedAt: null,
  }).lean()) as MembershipRow[];
  const byMember = new Map<string, MembershipRow[]>();
  for (const m of live)
    byMember.set(String(m.memberId), [...(byMember.get(String(m.memberId)) ?? []), m]);
  return candidates.filter((c) => {
    const all = byMember.get(String(c.memberId)) ?? [];
    return (
      String(latestOf(all)._id) === String(c._id) &&
      !all.some((m) => String(m.previousMembershipId) === String(c._id))
    );
  });
}

/** The end-date range that holds a renewal view. Lapsed is everything older than 30 days. */
const rangeOf = (view: RenewalState, today: string): { from?: string; to?: string } =>
  view === 'due'
    ? { from: today, to: addDays(today, RENEWAL_DUE_DAYS) }
    : view === 'overdue'
      ? { from: addDays(today, -OVERDUE_WINDOW_DAYS), to: addDays(today, -1) }
      : { to: addDays(today, -OVERDUE_WINDOW_DAYS - 1) };

async function targets(view: RenewalState, today: string): Promise<MembershipRow[]> {
  const rows = await unrenewedLatest(rangeOf(view, today));
  return rows.filter((m) => renewalState(m, false, today) === view);
}

/** The nav badge: due plus overdue. Lapsed members are not counted. */
export async function renewalCount(now: Date): Promise<RenewalCount> {
  const today = todayIst(now);
  const [due, overdue] = await Promise.all([targets('due', today), targets('overdue', today)]);
  return { due: due.length, overdue: overdue.length };
}

/**
 * The staff list for one view. Due: soonest end first. Overdue and lapsed: most recent end first.
 * The phone is returned for members the actor manages (owner and admin), on this endpoint only.
 */
export async function renewalList(
  actor: Actor,
  view: RenewalState,
  now: Date,
): Promise<RenewalsList> {
  const today = todayIst(now);
  const all = await targets(view, today);
  const sign = view === 'due' ? 1 : -1;
  all.sort(
    (a, b) =>
      sign * a.endDate.localeCompare(b.endDate) || String(a._id).localeCompare(String(b._id)),
  );
  const page = all.slice(0, RENEWAL_LIST_MAX);
  const ids = page.map((m) => m._id);
  const [summaries, users, reminders, contacts] = await Promise.all([
    membershipSummaries(page, today),
    User.find({ _id: { $in: page.map((m) => m.memberId) } })
      .select('+phone')
      .lean(),
    RenewalReminder.find({ membershipId: { $in: ids }, status: 'sent' })
      .sort({ at: -1, _id: -1 })
      .lean(),
    RenewalContact.find({ membershipId: { $in: ids } })
      .sort({ at: -1, _id: -1 })
      .lean(),
  ]);
  const staff = await loadNames(contacts.map((c) => c.by));
  const userById = new Map(users.map((u) => [String(u._id), u]));
  const summaryById = new Map(summaries.map((s) => [s.id, s]));
  const reminderOf = new Map<string, (typeof reminders)[number]>();
  for (const r of reminders)
    if (!reminderOf.has(String(r.membershipId))) reminderOf.set(String(r.membershipId), r);
  const contactOf = new Map<string, (typeof contacts)[number]>();
  for (const c of contacts)
    if (!contactOf.has(String(c.membershipId))) contactOf.set(String(c.membershipId), c);

  const rows = page.flatMap((m): RenewalRow[] => {
    const summary = summaryById.get(String(m._id));
    const user = userById.get(String(m.memberId));
    if (!summary || !user) return [];
    const reminder = reminderOf.get(String(m._id));
    const contact = contactOf.get(String(m._id));
    return [
      {
        membership: summary,
        member: {
          id: String(user._id),
          firstName: user.firstName,
          phone: canManage(actor.role, 'member') ? (user.phone ?? null) : null,
          status: user.status,
        },
        lastReminder: reminder
          ? {
              stage: reminder.stage,
              at: reminder.at.toISOString(),
              message: reminder.message ?? null,
            }
          : null,
        lastContact: contact
          ? {
              channel: contact.channel,
              at: contact.at.toISOString(),
              by: { firstName: staff.get(String(contact.by))?.firstName ?? 'Former staff' },
            }
          : null,
      },
    ];
  });
  return { rows, total: all.length };
}

/**
 * Logs that staff tapped the WhatsApp, SMS or call link for a membership. It records the tap, not a
 * delivery: nothing is sent from the server, and no phone number or text is stored.
 */
export async function logContact(
  actor: Actor,
  membershipId: string,
  channel: ContactChannel,
  now: Date,
) {
  const oid = toOid(membershipId);
  const membership = oid
    ? await Membership.findOne({ _id: oid, voidedAt: null }, { memberId: 1 }).lean()
    : null;
  if (!membership) throw notFound.membership();
  const contact = await RenewalContact.create({
    membershipId: membership._id,
    memberId: membership.memberId,
    channel,
    by: actor.id,
    at: now,
  });
  await audit({
    actorId: actor.id,
    action: 'renewal.contact',
    entity: 'membership',
    entityId: membership._id,
    after: { membershipId: String(membership._id), channel },
  });
  const by = await loadNames([contact.by]);
  return {
    id: String(contact._id),
    membershipId: String(membership._id),
    channel,
    at: contact.at.toISOString(),
    by: { firstName: by.get(actor.id)?.firstName ?? '' },
  };
}
