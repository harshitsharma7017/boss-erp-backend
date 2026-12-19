import { describe, expect, it } from 'vitest';
import { canAssign, canDeleteTask, canMoveTask, doneAtFor, isOverdue } from './tasks';

const owner = { id: 'o', role: 'owner' as const };
const admin = { id: 'a1', role: 'admin' as const };
const trainer = { id: 't1', role: 'trainer' as const };
const task = { assigneeId: 't1', createdBy: 'a1' };

describe('canMoveTask (ANA-15)', () => {
  it('lets the assignee, the creator and the owner move it, nobody else', () => {
    expect(canMoveTask(trainer, task)).toBe(true);
    expect(canMoveTask(admin, task)).toBe(true);
    expect(canMoveTask(owner, task)).toBe(true);
    expect(canMoveTask({ id: 't2', role: 'trainer' }, task)).toBe(false);
    expect(canMoveTask({ id: 'a2', role: 'admin' }, task)).toBe(false);
    expect(canMoveTask({ id: 'm1', role: 'member' }, task)).toBe(false);
  });
  it('lets only the creator and the owner delete', () => {
    expect(canDeleteTask(admin, task)).toBe(true);
    expect(canDeleteTask(owner, task)).toBe(true);
    expect(canDeleteTask(trainer, task)).toBe(false);
    expect(canDeleteTask({ id: 'a2', role: 'admin' }, task)).toBe(false);
  });
});

describe('canAssign', () => {
  it('lets the owner assign to any admin or trainer, but not to a member or the owner', () => {
    expect(canAssign(owner, { id: 'a2', role: 'admin' })).toBe('ok');
    expect(canAssign(owner, trainer)).toBe('ok');
    expect(canAssign(owner, { id: 'm', role: 'member' })).toBe('invalid');
    expect(canAssign(owner, { id: 'o', role: 'owner' })).toBe('invalid');
  });
  it('lets an admin assign to themself and trainers only', () => {
    expect(canAssign(admin, admin)).toBe('ok');
    expect(canAssign(admin, trainer)).toBe('ok');
    expect(canAssign(admin, { id: 'a2', role: 'admin' })).toBe('not_allowed');
    expect(canAssign(admin, owner)).toBe('not_allowed');
    expect(canAssign(admin, { id: 'm', role: 'member' })).toBe('invalid');
  });
  it('lets nobody else assign', () => {
    expect(canAssign(trainer, trainer)).toBe('not_allowed');
  });
});

describe('doneAtFor', () => {
  const now = new Date('2026-12-17T06:00:00Z');
  const before = new Date('2026-12-10T06:00:00Z');
  it('sets doneAt on done, keeps an earlier one, clears it otherwise', () => {
    expect(doneAtFor('done', now)).toEqual(now);
    expect(doneAtFor('done', now, before)).toEqual(before);
    expect(doneAtFor('in_progress', now, before)).toBeNull();
    expect(doneAtFor('plan', now)).toBeNull();
  });
});

describe('isOverdue', () => {
  it('is overdue only when not done and the due day has passed', () => {
    expect(isOverdue({ status: 'plan', dueOn: '2026-12-16' }, '2026-12-17')).toBe(true);
    expect(isOverdue({ status: 'plan', dueOn: '2026-12-17' }, '2026-12-17')).toBe(false);
    expect(isOverdue({ status: 'in_progress', dueOn: '2026-12-01' }, '2026-12-17')).toBe(true);
    expect(isOverdue({ status: 'done', dueOn: '2026-12-01' }, '2026-12-17')).toBe(false);
    expect(isOverdue({ status: 'plan', dueOn: null }, '2026-12-17')).toBe(false);
  });
});
