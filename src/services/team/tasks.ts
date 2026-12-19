import type { Types } from 'mongoose';
import {
  TASKS_LIST_MAX,
  type CreateTask,
  type Role,
  type Task,
  type TaskStatus,
  type TasksQuery,
  type UpdateTask,
} from '../../contract';
import {
  canAssign,
  canDeleteTask,
  canMoveTask,
  doneAtFor,
  isOverdue,
} from '../../domain/staff/tasks';
import { todayIst } from '../../domain/roster-rules/week';
import { audit } from '../../lib/audit';
import { HttpError } from '../../lib/http-error';
import { StaffTask, type StaffTaskRow } from '../../models/staff-task';
import { User } from '../../models/user';
import { loadNames } from '../finance/dto';
import { isDuplicate, toOid } from '../finance/errors';

type Actor = { id: string; role: Role };
const err = (status: number, message: string, code: string) => new HttpError(status, message, code);
const taskNotFound = () => err(404, 'Task not found', 'task_not_found');

/** The tasks as the contract shows them: names from the user records, `overdue` worked out on the server. */
export async function taskDtos(rows: StaffTaskRow[], now: Date): Promise<Task[]> {
  const today = todayIst(now);
  const names = await loadNames(rows.flatMap((r) => [r.assigneeId, r.createdBy]));
  const user = (id: Types.ObjectId) => {
    const u = names.get(String(id));
    return {
      id: String(id),
      firstName: u?.firstName ?? 'Former staff',
      role: u?.role ?? ('admin' as const),
    };
  };
  return rows.map((r) => ({
    id: String(r._id),
    title: r.title,
    note: r.note ?? '',
    assignee: user(r.assigneeId),
    createdBy: user(r.createdBy),
    dueOn: r.dueOn ?? null,
    status: r.status,
    doneAt: r.doneAt ? r.doneAt.toISOString() : null,
    overdue: isOverdue({ status: r.status, dueOn: r.dueOn ?? null }, today),
  }));
}

async function assigneeFor(actor: Actor, assigneeId: string) {
  const oid = toOid(assigneeId);
  const user = oid ? await User.findById(oid, { role: 1, status: 1 }).lean() : null;
  const invalid = () => err(400, 'Pick an active admin or trainer', 'assignee_invalid');
  if (!user || user.status !== 'active') throw invalid();
  const verdict = canAssign(actor, { id: String(user._id), role: user.role });
  if (verdict === 'invalid') throw invalid();
  if (verdict === 'not_allowed') {
    throw err(403, 'You cannot give a task to that person', 'assignee_not_allowed');
  }
  return user._id;
}

/** Idempotent on (creator, clientId): a replay returns the stored task. */
export async function createTask(actor: Actor, input: CreateTask) {
  const replay = () =>
    StaffTask.findOne({
      createdBy: actor.id,
      clientId: input.clientId,
    }).lean() as Promise<StaffTaskRow | null>;
  const again = await replay();
  if (again) return { row: again, created: false };
  const assigneeId = await assigneeFor(actor, input.assigneeId);
  try {
    const created = await StaffTask.create({
      title: input.title,
      note: input.note ?? '',
      assigneeId,
      createdBy: actor.id,
      dueOn: input.dueOn ?? null,
      clientId: input.clientId,
    });
    const row = created.toObject() as StaffTaskRow;
    await audit({
      actorId: actor.id,
      action: 'task.create',
      entity: 'task',
      entityId: row._id,
      after: { assigneeId: String(assigneeId) },
    });
    return { row, created: true };
  } catch (e) {
    if (isDuplicate(e, 'clientId')) {
      const raced = await replay();
      if (raced) return { row: raced, created: false };
    }
    throw e;
  }
}

/** Newest change first, at most `TASKS_LIST_MAX`. */
export async function listTasks(q: TasksQuery) {
  const filter: Record<string, unknown> = {};
  if (q.status) filter.status = q.status;
  if (q.assigneeId) {
    const oid = toOid(q.assigneeId);
    if (!oid) return [];
    filter.assigneeId = oid;
  }
  return (await StaffTask.find(filter)
    .sort({ updatedAt: -1, _id: -1 })
    .limit(TASKS_LIST_MAX)
    .lean()) as StaffTaskRow[];
}

async function load(id: string) {
  const oid = toOid(id);
  const row = oid ? ((await StaffTask.findById(oid).lean()) as StaffTaskRow | null) : null;
  if (!row) throw taskNotFound();
  return row;
}
const parties = (row: StaffTaskRow) => ({
  assigneeId: String(row.assigneeId),
  createdBy: String(row.createdBy),
});

/**
 * Owner and admin. The owner may change any task; an admin only one they created or that is theirs
 * (403 `task_forbidden`). A new assignee follows the same rules as on create. The audit row lists the
 * field names changed, never the title or note.
 */
export async function updateTask(actor: Actor, id: string, input: UpdateTask, now: Date) {
  const row = await load(id);
  if (!canMoveTask(actor, parties(row)))
    throw err(403, 'You cannot change this task', 'task_forbidden');
  const set: Record<string, unknown> = {};
  if (input.title !== undefined) set.title = input.title;
  if (input.note !== undefined) set.note = input.note;
  if (input.dueOn !== undefined) set.dueOn = input.dueOn;
  if (input.assigneeId !== undefined) set.assigneeId = await assigneeFor(actor, input.assigneeId);
  if (input.status !== undefined) {
    set.status = input.status;
    set.doneAt = doneAtFor(input.status, now, row.doneAt ?? null);
  }
  const updated = (await StaffTask.findByIdAndUpdate(
    row._id,
    { $set: set },
    { returnDocument: 'after' },
  ).lean()) as StaffTaskRow;
  await audit({
    actorId: actor.id,
    action: 'task.update',
    entity: 'task',
    entityId: row._id,
    after: {
      changed: Object.keys(input).filter((k) => input[k as keyof UpdateTask] !== undefined),
    },
  });
  return updated;
}

export async function deleteTask(actor: Actor, id: string): Promise<void> {
  const row = await load(id);
  if (!canDeleteTask(actor, parties(row)))
    throw err(403, 'You cannot delete this task', 'task_forbidden');
  await StaffTask.deleteOne({ _id: row._id });
  await audit({
    actorId: actor.id,
    action: 'task.delete',
    entity: 'task',
    entityId: row._id,
    after: { assigneeId: String(row.assigneeId) },
  });
}

/** An assignee moves their own task between Plan, In progress and Done. Not audited: `doneAt` records it. */
export async function moveOwnTask(actor: Actor, id: string, status: TaskStatus, now: Date) {
  const row = await load(id);
  if (String(row.assigneeId) !== actor.id)
    throw err(403, 'That task is not yours', 'not_your_task');
  return (await StaffTask.findByIdAndUpdate(
    row._id,
    { $set: { status, doneAt: doneAtFor(status, now, row.doneAt ?? null) } },
    { returnDocument: 'after' },
  ).lean()) as StaffTaskRow;
}

export async function ownTasks(assigneeId: string) {
  return (await StaffTask.find({ assigneeId })
    .sort({ updatedAt: -1, _id: -1 })
    .limit(TASKS_LIST_MAX)
    .lean()) as StaffTaskRow[];
}

/** Tasks not yet done that are theirs: the number on the nav badge. */
export const openTaskCount = (assigneeId: string) =>
  StaffTask.countDocuments({ assigneeId, status: { $ne: 'done' } });
