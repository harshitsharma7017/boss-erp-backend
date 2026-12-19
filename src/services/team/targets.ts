import { Types } from 'mongoose';
import {
  STAFF_METRIC_UNITS,
  type PutStaffTarget,
  type Role,
  type StaffMetric,
  type StaffTarget as StaffTargetDto,
} from '../../contract';
import {
  istMonthRange,
  metricAllowedForRole,
  targetMonthAllowed,
} from '../../domain/analytics/staff-metrics';
import { kpiAsOf } from '../../domain/analytics/kpis';
import { nameKeyOf } from '../../domain/text/name-key';
import { todayIst } from '../../domain/roster-rules/week';
import { audit } from '../../lib/audit';
import { HttpError } from '../../lib/http-error';
import { Inquiry } from '../../models/inquiry';
import { Membership } from '../../models/membership';
import { Payment } from '../../models/payment';
import { StaffTarget, type StaffTargetRow } from '../../models/staff-target';
import { User } from '../../models/user';
import { loadNames } from '../finance/dto';
import { isDuplicate, toOid } from '../finance/errors';

type Actor = { id: string; role: Role };
const err = (status: number, message: string, code: string) => new HttpError(status, message, code);
const notFound = () => err(404, 'Target not found', 'target_not_found');

/**
 * What the server measured for each (staff, metric) in one month; the formulas are written on
 * `domain/analytics/staff-metrics.ts`. Only the queries a metric needs are run.
 */
async function measure(
  month: string,
  today: string,
  staffIds: string[],
  metrics: Set<StaffMetric>,
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!staffIds.length) return out;
  const ids = staffIds.map((s) => new Types.ObjectId(s));
  const first = `${month}-01`;
  const last = `${month}-31`; // a plain string range: every IST day of the month sorts below it
  const range = istMonthRange(month);
  const asOf = kpiAsOf(month, today);
  const jobs: Promise<void>[] = [];

  if (metrics.has('memberships_sold') || metrics.has('renewals_sold')) {
    jobs.push(
      Membership.aggregate<{ _id: { by: Types.ObjectId; kind: string }; n: number }>([
        {
          $match: {
            voidedAt: null,
            source: 'sale',
            soldBy: { $in: ids },
            soldOn: { $gte: first, $lte: last },
          },
        },
        { $group: { _id: { by: '$soldBy', kind: '$kind' }, n: { $sum: 1 } } },
      ]).then((rows) => {
        for (const r of rows) {
          const by = String(r._id.by);
          out.set(`${by}|memberships_sold`, (out.get(`${by}|memberships_sold`) ?? 0) + r.n);
          if (r._id.kind === 'renewal') out.set(`${by}|renewals_sold`, r.n);
        }
      }),
    );
  }
  if (metrics.has('collections')) {
    jobs.push(
      Payment.aggregate<{ _id: Types.ObjectId; total: number }>([
        {
          $match: {
            voidedAt: null,
            recordedBy: { $in: ids },
            receivedOn: { $gte: first, $lte: last },
          },
        },
        { $group: { _id: '$recordedBy', total: { $sum: '$amountPaise' } } },
      ]).then((rows) => {
        for (const r of rows) out.set(`${r._id}|collections`, r.total);
      }),
    );
  }
  if (metrics.has('leads_converted')) {
    jobs.push(
      Inquiry.aggregate<{ _id: Types.ObjectId; n: number }>([
        {
          $match: {
            status: 'enrolled',
            closedBy: { $in: ids },
            closedAt: { $gte: range.from, $lt: range.to },
          },
        },
        { $group: { _id: '$closedBy', n: { $sum: 1 } } },
      ]).then((rows) => {
        for (const r of rows) out.set(`${r._id}|leads_converted`, r.n);
      }),
    );
  }
  if (metrics.has('active_clients')) {
    jobs.push(
      Membership.aggregate<{ _id: Types.ObjectId; n: number }>([
        {
          $match: {
            voidedAt: null,
            trainerId: { $in: ids },
            startDate: { $lte: asOf },
            endDate: { $gte: asOf },
          },
        },
        { $group: { _id: { t: '$trainerId', m: '$memberId' } } },
        { $group: { _id: '$_id.t', n: { $sum: 1 } } },
      ]).then((rows) => {
        for (const r of rows) out.set(`${r._id}|active_clients`, r.n);
      }),
    );
  }
  await Promise.all(jobs);
  return out;
}

/** The targets as the contract shows them, each with its measured actual. */
export async function targetDtos(rows: StaffTargetRow[], now: Date): Promise<StaffTargetDto[]> {
  const today = todayIst(now);
  const names = await loadNames(rows.map((r) => r.staffId));
  const byMonth = new Map<string, StaffTargetRow[]>();
  for (const r of rows) byMonth.set(r.month, [...(byMonth.get(r.month) ?? []), r]);
  const measured = new Map<string, Map<string, number>>();
  await Promise.all(
    [...byMonth].map(async ([month, list]) => {
      measured.set(
        month,
        await measure(
          month,
          today,
          [...new Set(list.map((r) => String(r.staffId)))],
          new Set(list.map((r) => r.metric)),
        ),
      );
    }),
  );
  return rows.map((r) => {
    const staffId = String(r.staffId);
    const who = names.get(staffId);
    return {
      id: String(r._id),
      staff: {
        id: staffId,
        firstName: who?.firstName ?? 'Former staff',
        role: who?.role ?? ('admin' as const),
      },
      month: r.month,
      metric: r.metric,
      label: r.metric === 'custom' ? (r.label ?? null) : null,
      target: r.target,
      actual:
        r.metric === 'custom'
          ? r.manualProgress
          : (measured.get(r.month)?.get(`${staffId}|${r.metric}`) ?? 0),
      unit: STAFF_METRIC_UNITS[r.metric],
    };
  });
}

const byStaffThenMetric = (a: StaffTargetDto, b: StaffTargetDto) =>
  a.staff.firstName.localeCompare(b.staff.firstName) ||
  a.metric.localeCompare(b.metric) ||
  (a.label ?? '').localeCompare(b.label ?? '');

/** Every staff target of a month (the current one by default), with actuals. */
export async function listStaffTargets(month: string | undefined, now: Date) {
  const m = month ?? todayIst(now).slice(0, 7);
  const rows = (await StaffTarget.find({ month: m }).lean()) as StaffTargetRow[];
  return (await targetDtos(rows, now)).sort(byStaffThenMetric);
}

/**
 * Owner only. Sets or replaces the target for one staff member, month and metric (and label, for
 * custom): the same key never makes two rows, and a changed target keeps any typed progress. The
 * metric must suit the staff member's role (400 `metric_not_for_role`) and the month may be at most 3
 * ahead (400 `month_invalid`). The audit row holds ids and the metric, never the label.
 */
export async function putStaffTarget(actor: Actor, input: PutStaffTarget, now: Date) {
  if (!targetMonthAllowed(input.month, todayIst(now))) {
    throw err(400, 'That month is too far ahead', 'month_invalid');
  }
  const oid = toOid(input.staffId);
  const staff = oid ? await User.findById(oid, { role: 1, status: 1 }).lean() : null;
  if (!staff || staff.status !== 'active' || (staff.role !== 'admin' && staff.role !== 'trainer')) {
    throw err(400, 'Pick an active admin or trainer', 'staff_invalid');
  }
  if (!metricAllowedForRole(staff.role, input.metric)) {
    throw err(400, 'That metric does not suit this role', 'metric_not_for_role');
  }
  const label = input.metric === 'custom' ? (input.label ?? null) : null;
  const key = {
    staffId: staff._id,
    month: input.month,
    metric: input.metric,
    labelKey: label ? nameKeyOf(label) : '',
  };
  const write = () =>
    StaffTarget.findOneAndUpdate(
      key,
      {
        $set: { target: input.target, label },
        $setOnInsert: { createdBy: actor.id, manualProgress: 0 },
      },
      { upsert: true, returnDocument: 'after' },
    ).lean() as Promise<StaffTargetRow>;
  let row: StaffTargetRow;
  try {
    row = await write();
  } catch (e) {
    if (!isDuplicate(e)) throw e;
    row = await write(); // a concurrent first write won the unique key: update it
  }
  await audit({
    actorId: actor.id,
    action: 'staff_target.set',
    entity: 'staff_target',
    entityId: row._id,
    after: { staffId: String(staff._id), month: input.month, metric: input.metric },
  });
  return (await targetDtos([row], now))[0]!;
}

export async function deleteStaffTarget(actor: Actor, id: string): Promise<void> {
  const oid = toOid(id);
  const row = oid
    ? ((await StaffTarget.findByIdAndDelete(oid).lean()) as StaffTargetRow | null)
    : null;
  if (!row) throw notFound();
  await audit({
    actorId: actor.id,
    action: 'staff_target.delete',
    entity: 'staff_target',
    entityId: row._id,
    after: { staffId: String(row.staffId), month: row.month, metric: row.metric },
  });
}

/** A staff member types their own progress on a custom target. Not audited (the value is theirs to change). */
export async function setCustomProgress(
  actor: Actor,
  id: string,
  manualProgress: number,
  now: Date,
) {
  const oid = toOid(id);
  const row = oid ? ((await StaffTarget.findById(oid).lean()) as StaffTargetRow | null) : null;
  if (!row) throw notFound();
  if (String(row.staffId) !== actor.id) {
    throw err(403, 'That target is not yours', 'not_your_target');
  }
  if (row.metric !== 'custom') {
    throw err(409, 'Only a custom target takes typed progress', 'not_custom');
  }
  const updated = (await StaffTarget.findByIdAndUpdate(
    oid,
    { $set: { manualProgress } },
    { returnDocument: 'after' },
  ).lean()) as StaffTargetRow;
  return (await targetDtos([updated], now))[0]!;
}

/** The signed-in staff member's own targets for a month. */
export async function ownTargets(staffId: string, month: string, now: Date) {
  const rows = (await StaffTarget.find({ staffId, month }).lean()) as StaffTargetRow[];
  return (await targetDtos(rows, now)).sort(byStaffThenMetric);
}
