import { describe, expect, it } from 'vitest';
import {
  dueReminders,
  overlaps,
  reminderSchedule,
  suggestSession,
  validateSession,
} from './booking';

// 2026-12-11 10:00 UTC = 15:30 IST (Friday)
const NOW = new Date('2026-12-11T10:00:00Z');
const at = (date: string, time: string) => new Date(`${date}T${time}:00+05:30`);

describe('suggestSession (B-05)', () => {
  it('uses the shared slot, today if it is at least 2 h 15 min away', () => {
    expect(
      suggestSession({ slotA: '18:30', slotB: '18:30', bookerSlot: '18:30', now: NOW }),
    ).toEqual({
      date: '2026-12-11',
      startTime: '18:30',
    });
  });
  it('rolls to the next day when too close for both reminders', () => {
    // 15:30 IST + 2h15 = 17:45; 17:30 is too soon, 17:45 would not be on the grid.
    expect(
      suggestSession({ slotA: '17:30', slotB: '17:30', bookerSlot: '17:30', now: NOW }),
    ).toEqual({
      date: '2026-12-12',
      startTime: '17:30',
    });
    expect(
      suggestSession({
        slotA: '17:30',
        slotB: '17:30',
        bookerSlot: '17:30',
        now: new Date('2026-12-11T09:45:00Z'),
      }).date,
    ).toBe('2026-12-11');
  });
  it('takes the earlier of two adjacent slots, else the booker slot', () => {
    expect(
      suggestSession({ slotA: '19:00', slotB: '18:30', bookerSlot: '19:00', now: NOW }).startTime,
    ).toBe('18:30');
    expect(
      suggestSession({ slotA: '19:00', slotB: '07:00', bookerSlot: '19:00', now: NOW }).startTime,
    ).toBe('19:00');
  });
});

describe('validateSession', () => {
  it('accepts a grid slot from 30 minutes to 14 days ahead', () => {
    expect(validateSession({ date: '2026-12-11', startTime: '16:00', now: NOW })).toBeNull();
    expect(validateSession({ date: '2026-12-25', startTime: '18:30', now: NOW })).toBeNull();
  });
  it('rejects off-grid, too soon and too far', () => {
    expect(validateSession({ date: '2026-12-12', startTime: '18:15', now: NOW })).toBe(
      'invalid_slot',
    );
    expect(validateSession({ date: 'nope', startTime: '18:30', now: NOW })).toBe('invalid_slot');
    expect(validateSession({ date: '2026-12-11', startTime: '15:30', now: NOW })).toBe(
      'session_too_soon',
    );
    expect(
      validateSession({
        date: '2026-12-11',
        startTime: '16:00',
        now: new Date('2026-12-11T10:01:00Z'),
      }),
    ).toBe('session_too_soon');
    expect(validateSession({ date: '2026-12-26', startTime: '18:30', now: NOW })).toBe(
      'session_too_far',
    );
  });
});

describe('overlaps', () => {
  it('60-minute windows intersect only when closer than an hour', () => {
    expect(overlaps(at('2026-12-12', '18:00'), at('2026-12-12', '18:30'))).toBe(true);
    expect(overlaps(at('2026-12-12', '18:00'), at('2026-12-12', '18:00'))).toBe(true);
    expect(overlaps(at('2026-12-12', '18:00'), at('2026-12-12', '19:00'))).toBe(false);
  });
});

describe('reminders', () => {
  it('schedules 2 h and 15 min before', () => {
    const s = reminderSchedule(at('2026-12-12', '18:30'), NOW);
    expect(s.map((r) => [r.kind, r.sendAt.toISOString(), r.status])).toEqual([
      ['2h', '2026-12-12T11:00:00.000Z', 'pending'],
      ['15m', '2026-12-12T12:45:00.000Z', 'pending'],
    ]);
  });
  it('a late booking leaves the 2 h reminder skipped', () => {
    const s = reminderSchedule(at('2026-12-11', '17:00'), NOW); // starts in 1 h 30
    expect(s.map((r) => r.status)).toEqual(['skipped', 'pending']);
  });
  it('dueReminders sends due ones, skips those of a started session, ignores the rest', () => {
    const startsAt = at('2026-12-12', '18:30');
    const reminders = reminderSchedule(startsAt, NOW);
    expect(dueReminders({ startsAt, reminders }, new Date('2026-12-12T10:59:59.999Z'))).toEqual({
      send: [],
      skip: [],
    });
    expect(dueReminders({ startsAt, reminders }, new Date('2026-12-12T11:00:00Z'))).toEqual({
      send: ['2h'],
      skip: [],
    });
    expect(dueReminders({ startsAt, reminders }, new Date('2026-12-12T12:45:00Z')).send).toEqual([
      '2h',
      '15m',
    ]);
    expect(dueReminders({ startsAt, reminders }, new Date('2026-12-12T12:50:00Z')).send).toEqual([
      '2h',
      '15m',
    ]);
    expect(dueReminders({ startsAt, reminders }, startsAt)).toEqual({
      send: [],
      skip: ['2h', '15m'],
    });
    const sent = reminders.map((r) => ({ ...r, status: 'sent' as const }));
    expect(dueReminders({ startsAt, reminders: sent }, startsAt)).toEqual({ send: [], skip: [] });
  });
});
