import { addDays, todayIst } from '../../domain/roster-rules';
import { nameKeyOf } from '../../domain/text/name-key';
import { KIND, oid } from './ids';
import { byKey } from './users';

const rupees = (n: number) => n * 100;

/**
 * KPI targets, staff targets and tasks for the seed day's month (IST), so the owner's tiles and the
 * team board have something to show. The figures are dev samples, not the owner's real goals.
 * Priya (admin): memberships and collections; Rahul (trainer): active clients and a custom goal.
 * Five tasks: one overdue, one in progress, one done yesterday.
 */
export function buildTeam(now: Date) {
  const today = todayIst(now);
  const month = today.slice(0, 7);
  const owner = byKey('owner')._id;
  const priya = byKey('admin')._id;
  const rahul = byKey('trainerA')._id;
  const neha = byKey('trainerB')._id;
  const stamps = { createdAt: now, updatedAt: now };

  const kpiSpecs: [string, number][] = [
    ['revenue', rupees(200000)],
    ['new_members', 20],
    ['renewal_rate', 70],
    ['active_members', 60],
    ['avg_daily_checkins', 10],
    ['lead_conversion', 30],
    ['collection_rate', 90],
  ];
  const kpiTargets = kpiSpecs.map(([kpi, value], i) => ({
    _id: oid(KIND.kpiTarget, i + 1),
    month,
    kpi,
    value,
    updatedBy: owner,
    ...stamps,
  }));

  const targetSpecs: [string, unknown, string, string | null, number, number][] = [
    ['t1', priya, 'memberships_sold', null, 10, 0],
    ['t2', priya, 'collections', null, rupees(150000), 0],
    ['t3', rahul, 'active_clients', null, 20, 0],
    ['t4', rahul, 'custom', 'PT upsells', 5, 2],
  ];
  const staffTargets = targetSpecs.map(([, staffId, metric, label, target, progress], i) => ({
    _id: oid(KIND.staffTarget, i + 1),
    staffId,
    month,
    metric,
    label,
    labelKey: label ? nameKeyOf(label) : '',
    target,
    manualProgress: progress,
    createdBy: owner,
    ...stamps,
  }));

  const taskSpecs: [string, unknown, unknown, string | null, 'plan' | 'in_progress' | 'done'][] = [
    ['Call this week\u2019s overdue members', priya, owner, addDays(today, -3), 'in_progress'],
    ['Order new yoga mats', priya, owner, addDays(today, 5), 'plan'],
    ['Update the front desk price list', priya, priya, addDays(today, 2), 'done'],
    ['Plan the Saturday strength workshop', rahul, priya, addDays(today, 1), 'plan'],
    ['Check the Pilates reformers', neha, owner, null, 'plan'],
  ];
  const yesterday = new Date(now.getTime() - 24 * 3600 * 1000);
  const tasks = taskSpecs.map(([title, assigneeId, createdBy, dueOn, status], i) => ({
    _id: oid(KIND.task, i + 1),
    title,
    note: '',
    assigneeId,
    createdBy,
    dueOn,
    status,
    doneAt: status === 'done' ? yesterday : null,
    clientId: `seed-task-${i + 1}`,
    createdAt: now,
    updatedAt: now,
  }));

  return { kpiTargets, staffTargets, tasks };
}
