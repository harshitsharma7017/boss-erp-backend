import type { Role, TaskStatus } from '../../contract';

export { TASK_STATUSES } from '../../contract';

type Actor = { id: string; role: Role };
type TaskParties = { assigneeId: string; createdBy: string };

/**
 * Any status may move to any other. Who may move (and, for owner and admin, edit) a task: its
 * assignee, its creator, or the owner.
 */
export function canMoveTask(actor: Actor, task: TaskParties): boolean {
  return actor.role === 'owner' || actor.id === task.assigneeId || actor.id === task.createdBy;
}

/** Deleting is for the creator and the owner. */
export function canDeleteTask(actor: Actor, task: TaskParties): boolean {
  return actor.role === 'owner' || actor.id === task.createdBy;
}

/**
 * Who a task may be given to. The owner assigns to any admin or trainer; an admin only to themself
 * or a trainer (never the owner or another admin). Nobody else assigns.
 */
export function canAssign(
  actor: Actor,
  assignee: { id: string; role: Role },
): 'ok' | 'not_allowed' | 'invalid' {
  if (assignee.role !== 'admin' && assignee.role !== 'trainer') return 'invalid';
  if (actor.role === 'owner') return 'ok';
  if (actor.role === 'admin') {
    return assignee.role === 'trainer' || assignee.id === actor.id ? 'ok' : 'not_allowed';
  }
  return 'not_allowed';
}

/** When a task was finished: set on the move to done and kept if it is already done, cleared when it moves out. */
export function doneAtFor(status: TaskStatus, now: Date, current: Date | null = null): Date | null {
  return status === 'done' ? (current ?? now) : null;
}

/** Not done, and its due day (IST) is before today. */
export function isOverdue(task: { status: TaskStatus; dueOn: string | null }, today: string) {
  return task.status !== 'done' && task.dueOn !== null && task.dueOn < today;
}
