import { describe, expect, it } from 'vitest';
import { todayIst } from '../roster-rules';
import { inReminderHours, reminderPlan, stageDate, REMINDER_LOOKBACK_DAYS } from './reminders';

// The membership under test ends on Sunday 2026-12-20: d7 12-13, d3 12-17, d0 12-20, overdue 12-21.
const END = '2026-12-20';

describe('stageDate', () => {
  it('is 7 and 3 days before the end, the end, and the day after', () => {
    expect(stageDate(END, 'd7')).toBe('2026-12-13');
    expect(stageDate(END, 'd3')).toBe('2026-12-17');
    expect(stageDate(END, 'd0')).toBe('2026-12-20');
    expect(stageDate(END, 'overdue')).toBe('2026-12-21');
  });
  it('crosses month and year ends', () => {
    expect(stageDate('2026-12-31', 'overdue')).toBe('2027-01-01');
    expect(stageDate('2027-01-05', 'd7')).toBe('2026-12-29');
    expect(stageDate('2028-03-01', 'd3')).toBe('2028-02-27'); // leap year
    expect(stageDate('2026-03-02', 'd3')).toBe('2026-02-27');
  });
  it('looks back 8 days', () => {
    expect(REMINDER_LOOKBACK_DAYS).toBe(8);
  });
});

describe('reminderPlan (FIN-11)', () => {
  it('sends nothing before the first stage', () => {
    expect(reminderPlan(END, '2026-12-12', [])).toEqual({ send: null, skip: [] });
  });

  it('sends one stage per day it becomes due, then nothing more', () => {
    expect(reminderPlan(END, '2026-12-13', [])).toEqual({ send: 'd7', skip: [] });
    expect(reminderPlan(END, '2026-12-13', ['d7'])).toEqual({ send: null, skip: [] });
    expect(reminderPlan(END, '2026-12-16', ['d7'])).toEqual({ send: null, skip: [] });
    expect(reminderPlan(END, '2026-12-17', ['d7'])).toEqual({ send: 'd3', skip: [] });
    expect(reminderPlan(END, '2026-12-20', ['d7', 'd3'])).toEqual({ send: 'd0', skip: [] });
    expect(reminderPlan(END, '2026-12-21', ['d7', 'd3', 'd0'])).toEqual({
      send: 'overdue',
      skip: [],
    });
    expect(reminderPlan(END, '2026-12-21', ['d7', 'd3', 'd0', 'overdue'])).toEqual({
      send: null,
      skip: [],
    });
  });

  it('a sweep 5 days late sends the latest stage only and skips the rest', () => {
    // Down from 12-13 to 12-18: d7 and d3 are due, d3 is the latest.
    expect(reminderPlan(END, '2026-12-18', [])).toEqual({ send: 'd3', skip: ['d7'] });
    // Down until the end date: d0 is sent, d7 and d3 are skipped.
    expect(reminderPlan(END, '2026-12-20', [])).toEqual({ send: 'd0', skip: ['d7', 'd3'] });
    expect(reminderPlan(END, '2026-12-22', [])).toEqual({
      send: 'overdue',
      skip: ['d7', 'd3', 'd0'],
    });
  });

  it('never sends a stage that was already claimed, and skips unclaimed earlier ones once', () => {
    expect(reminderPlan(END, '2026-12-20', ['d0'])).toEqual({ send: null, skip: ['d7', 'd3'] });
    expect(reminderPlan(END, '2026-12-20', ['d7', 'd3', 'd0'])).toEqual({ send: null, skip: [] });
    // A stage that was skipped counts as handled.
    expect(reminderPlan(END, '2026-12-17', ['d7'])).toEqual({ send: 'd3', skip: [] });
  });

  it('sends the overdue reminder up to 7 days late and never after', () => {
    expect(reminderPlan(END, '2026-12-28', ['d7', 'd3', 'd0'])).toEqual({
      send: 'overdue',
      skip: [],
    });
    expect(reminderPlan(END, '2026-12-29', ['d7', 'd3', 'd0'])).toEqual({
      send: null,
      skip: ['overdue'],
    });
    // Never handled at all and far too late: nothing is sent, the due stages are skipped.
    expect(reminderPlan(END, '2026-12-29', [])).toEqual({
      send: null,
      skip: ['d7', 'd3', 'd0', 'overdue'],
    });
  });

  it('works across a month end', () => {
    const end = '2026-12-31';
    expect(reminderPlan(end, '2026-12-24', [])).toEqual({ send: 'd7', skip: [] });
    expect(reminderPlan(end, '2027-01-01', ['d7', 'd3', 'd0'])).toEqual({
      send: 'overdue',
      skip: [],
    });
  });

  it('takes the IST day at the day boundary (18:29Z is 23:59 IST, 18:30Z is the next day)', () => {
    const before = todayIst(new Date('2026-12-16T18:29:59Z'));
    const after = todayIst(new Date('2026-12-16T18:30:00Z'));
    expect([before, after]).toEqual(['2026-12-16', '2026-12-17']);
    expect(reminderPlan(END, before, ['d7']).send).toBeNull();
    expect(reminderPlan(END, after, ['d7']).send).toBe('d3');
  });
});

describe('inReminderHours (FIN-11)', () => {
  const at = (iso: string) => new Date(iso);
  it('is closed at 08:59 IST and open from 09:00 IST', () => {
    expect(inReminderHours(at('2026-12-17T03:29:59Z'))).toBe(false); // 08:59:59
    expect(inReminderHours(at('2026-12-17T03:30:00Z'))).toBe(true); // 09:00
  });
  it('is open until 20:59 IST and closed from 21:00 IST', () => {
    expect(inReminderHours(at('2026-12-17T15:29:59Z'))).toBe(true); // 20:59:59
    expect(inReminderHours(at('2026-12-17T15:30:00Z'))).toBe(false); // 21:00
  });
  it('is closed overnight, including just after the IST midnight', () => {
    expect(inReminderHours(at('2026-12-17T18:29:59Z'))).toBe(false); // 23:59 IST
    expect(inReminderHours(at('2026-12-17T18:30:00Z'))).toBe(false); // 00:00 IST
    expect(inReminderHours(at('2026-12-17T00:00:00Z'))).toBe(false); // 05:30 IST
  });
  it('does not depend on the machine time zone or the UTC date', () => {
    // 2026-12-17T21:00Z is 02:30 IST on the 18th; 2026-12-18T04:00Z is 09:30 IST.
    expect(inReminderHours(at('2026-12-17T21:00:00Z'))).toBe(false);
    expect(inReminderHours(at('2026-12-18T04:00:00Z'))).toBe(true);
  });
});
