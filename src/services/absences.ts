import { Types } from 'mongoose';
import { type Absences, type AwayRow, type BackRow, type PublicUser } from '../contract';
import { absence, coverageStart } from '../domain/absences/rules';
import { addDays, todayIst } from '../domain/roster-rules/week';
import { audit } from '../lib/audit';
import { HttpError } from '../lib/http-error';
import { Absence } from '../models/absence';
import { CheckIn } from '../models/check-in';
import { CheckInStats } from '../models/check-in-stats';
import { Membership } from '../models/membership';
import { User } from '../models/user';

/** A member who is away today (3 or more whole IST days missed) and the facts the sweep and the list need. */
export interface AwayMember {
  memberId: string;
  firstName: string;
  trainerId: string | null;
  membershipId: string;
  /** The start of membership cover. */
  since: string;
  lastVisit: string | null;
  daysAway: number;
  anchorDate: string;
}

/**
 * Members with a live membership active today and an active member account who have missed 3 or more
 * whole days, most days away first. The last visit is `check_in_stats.runLastDate`, which always holds
 * the last live check-in date, so no check-in scan is needed. Expired, upcoming and voided memberships,
 * suspended users and non-members are never listed.
 */
export async function awayMembers(today: string): Promise<AwayMember[]> {
  const activeNow = await Membership.find(
    { voidedAt: null, startDate: { $lte: today }, endDate: { $gte: today } },
    { memberId: 1, trainerId: 1, startDate: 1 },
  ).lean();
  if (activeNow.length === 0) return [];
  const users = await User.find(
    { _id: { $in: activeNow.map((m) => m.memberId) }, role: 'member', status: 'active' },
    { firstName: 1 },
  ).lean();
  const ids = users.map((u) => u._id);
  const [all, stats] = await Promise.all([
    Membership.find(
      { memberId: { $in: ids }, voidedAt: null },
      { memberId: 1, startDate: 1, endDate: 1 },
    ).lean(),
    CheckInStats.find({ memberId: { $in: ids } }, { memberId: 1, runLastDate: 1 }).lean(),
  ]);
  const lastVisit = new Map(stats.map((s) => [String(s.memberId), s.runLastDate ?? null]));
  const rows: AwayMember[] = [];
  for (const u of users) {
    const id = String(u._id);
    const mine = all.filter((m) => String(m.memberId) === id);
    const since = coverageStart(mine, today);
    if (!since) continue;
    const view = absence({ lastVisit: lastVisit.get(id) ?? null, coverageStart: since, today });
    if (!view.away) continue;
    // The newest membership active today names the trainer.
    const current = activeNow
      .filter((m) => String(m.memberId) === id)
      .sort((a, b) => b.startDate.localeCompare(a.startDate))[0]!;
    rows.push({
      memberId: id,
      firstName: u.firstName,
      trainerId: current.trainerId ? String(current.trainerId) : null,
      membershipId: String(current._id),
      since,
      lastVisit: lastVisit.get(id) ?? null,
      daysAway: view.daysAway,
      anchorDate: view.anchorDate,
    });
  }
  return rows.sort((a, b) => b.daysAway - a.daysAway || a.firstName.localeCompare(b.firstName));
}

type AbsenceRow = {
  _id: Types.ObjectId;
  memberId: Types.ObjectId;
  anchorDate: string;
  trainerId?: Types.ObjectId | null;
  alertStatus?: string | null;
  alertAt?: Date | null;
  notificationIds?: Types.ObjectId[];
  contactedAt?: Date | null;
  contactedBy?: Types.ObjectId | null;
};

async function peopleOf(ids: (Types.ObjectId | string | null | undefined)[]) {
  const unique = [...new Set(ids.filter(Boolean).map(String))];
  const users = await User.find({ _id: { $in: unique } }, { firstName: 1, role: 1 }).lean();
  return new Map(users.map((u) => [String(u._id), u]));
}
const publicOf = (
  people: Map<string, { _id: unknown; firstName: string; role: string }>,
  id: string | null,
): PublicUser | null => {
  const u = id ? people.get(id) : undefined;
  return u ? ({ id: String(u._id), firstName: u.firstName, role: u.role } as PublicUser) : null;
};

async function toAwayRows(away: AwayMember[]): Promise<AwayRow[]> {
  if (away.length === 0) return [];
  const rows = (await Absence.find({
    $or: away.map((a) => ({ memberId: a.memberId, anchorDate: a.anchorDate })),
  }).lean()) as AbsenceRow[];
  const byKey = new Map(rows.map((r) => [`${r.memberId}|${r.anchorDate}`, r]));
  const people = await peopleOf([
    ...away.map((a) => a.trainerId),
    ...rows.map((r) => r.contactedBy),
  ]);
  return away.map((a) => {
    const row = byKey.get(`${a.memberId}|${a.anchorDate}`);
    const status =
      row?.alertStatus === 'sent' || row?.alertStatus === 'skipped' ? row.alertStatus : 'pending';
    const by = row?.contactedBy ? people.get(String(row.contactedBy)) : undefined;
    return {
      member: { id: a.memberId, firstName: a.firstName },
      trainer: publicOf(people, a.trainerId),
      lastVisit: a.lastVisit,
      since: a.since,
      daysAway: a.daysAway,
      alert: {
        status,
        at: status === 'pending' ? null : (row?.alertAt?.toISOString() ?? null),
        toTrainer: status === 'sent' && (row?.notificationIds?.length ?? 0) > 1,
      },
      contacted:
        row?.contactedAt && by
          ? { at: row.contactedAt.toISOString(), by: { firstName: by.firstName } }
          : null,
    };
  });
}

/** Members who came back in the last 7 days after an absence that had a row (alerted, skipped or contacted). */
async function backRows(today: string): Promise<BackRow[]> {
  const from = addDays(today, -6);
  const recent = (await CheckIn.distinct('memberId', {
    date: { $gte: from, $lte: today },
    voidedAt: null,
  })) as Types.ObjectId[];
  if (recent.length === 0) return [];
  const rows = (await Absence.find({ memberId: { $in: recent } }).lean()) as AbsenceRow[];
  const out: { row: AbsenceRow; backOn: string }[] = [];
  for (const row of rows) {
    const first = await CheckIn.findOne(
      { memberId: row.memberId, voidedAt: null, date: { $gte: row.anchorDate } },
      { date: 1 },
    )
      .sort({ date: 1 })
      .lean();
    if (first && first.date >= from && first.date <= today) out.push({ row, backOn: first.date });
  }
  if (out.length === 0) return [];
  const people = await peopleOf(out.flatMap((o) => [o.row.memberId, o.row.trainerId]));
  return out
    .filter((o) => people.get(String(o.row.memberId))?.role === 'member')
    .sort(
      (a, b) =>
        b.backOn.localeCompare(a.backOn) || a.row.anchorDate.localeCompare(b.row.anchorDate),
    )
    .map(({ row, backOn }) => ({
      member: { id: String(row.memberId), firstName: people.get(String(row.memberId))!.firstName },
      trainer: publicOf(people, row.trainerId ? String(row.trainerId) : null),
      backOn,
      daysAway: Math.round(
        (Date.parse(`${backOn}T00:00:00Z`) - Date.parse(`${row.anchorDate}T00:00:00Z`)) /
          86_400_000,
      ),
    }));
}

export async function absencesFor(now: Date): Promise<Absences> {
  const today = todayIst(now);
  const [away, back] = await Promise.all([awayMembers(today).then(toAwayRows), backRows(today)]);
  return { today, away, back };
}

/** Staff mark a member as contacted (or undo it) for their current absence. Audited with ids and a boolean. */
export async function setContacted(
  actorId: string,
  memberId: string,
  contacted: boolean,
  now: Date,
): Promise<AwayRow> {
  if (!Types.ObjectId.isValid(memberId))
    throw new HttpError(404, 'Member not found', 'member_not_found');
  const user = await User.findOne({ _id: memberId, role: 'member' }, { _id: 1 }).lean();
  if (!user) throw new HttpError(404, 'Member not found', 'member_not_found');
  const today = todayIst(now);
  const current = (await awayMembers(today)).find((a) => a.memberId === memberId);
  if (!current) throw new HttpError(409, 'This member is not away', 'not_away');
  const row = await Absence.findOneAndUpdate(
    { memberId, anchorDate: current.anchorDate },
    {
      $set: contacted
        ? { contactedAt: now, contactedBy: actorId }
        : { contactedAt: null, contactedBy: null },
      $setOnInsert: {
        membershipId: current.membershipId,
        trainerId: current.trainerId,
        createdAt: new Date(),
      },
    },
    { upsert: true, returnDocument: 'after' },
  );
  await audit({
    actorId,
    action: 'absence.contact',
    entity: 'absence',
    entityId: row!._id,
    after: { memberId, contacted },
  });
  return (await toAwayRows([current]))[0]!;
}
